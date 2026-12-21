import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { DesktopBridge, DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, runArcOperation } from "../../packages/arc/src/index.ts";
import { arcOperationNames } from "../../packages/arc/src/operation-names.ts";
import { isArcArgument, parseArcReply } from "../../clients/desktop/src/arc-ipc.ts";
import { callArc } from "../../clients/desktop/src/arc-requests.ts";
import { desktopArcOperations } from "../../clients/ui/src/protocol/arc-operations.ts";
import { ELECTRON_EXPORTS } from "../support/electron-exports.ts";

interface EventFixture {
    ipc: EventEmitter;
    api: DesktopBridge;
}

let preloadFixture: Promise<EventFixture> | undefined;

function eventFixture(): Promise<EventFixture> {
    preloadFixture ??= (async () => {
        const ipc = new EventEmitter();
        let bridge: DesktopBridge | undefined;
        mock.module("electron", () => ({
            ...ELECTRON_EXPORTS,
            ipcRenderer: Object.assign(ipc, { sendSync: () => true }),
            contextBridge: { exposeInMainWorld: (_name: string, value: DesktopBridge) => { bridge = value; } },
            webUtils: {},
        }));
        await import("../../clients/desktop/src/preload.ts");
        if (!bridge) throw new Error("Desktop bridge was not exposed");
        return { ipc, api: bridge };
    })();
    return preloadFixture;
}

test("preload event subscriptions share a listener and clean up independently", async () => {
    const { ipc, api } = await eventFixture();
    const channel = "vera:event";
    const baseline = ipc.listenerCount(channel);
    expect(baseline).toBe(1);
    const calls: string[] = [];
    const event = { type: "window_shown", shown: true } as unknown as DesktopEvent;
    const callback = () => calls.push("same");
    const first = api.onEvent(callback);
    const second = api.onEvent(callback);
    const third = api.onEvent(() => { calls.push("throws"); throw new Error("failure"); });
    const fourth = api.onEvent(() => calls.push("last"));
    expect(ipc.listenerCount(channel)).toBe(baseline + 1);
    expect(() => ipc.emit(channel, {}, event)).not.toThrow();
    expect(calls).toEqual(["same", "same", "throws", "last"]);
    first();
    first();
    calls.length = 0;
    ipc.emit(channel, {}, event);
    expect(calls).toEqual(["same", "throws", "last"]);
    second();
    third();
    expect(ipc.listenerCount(channel)).toBe(baseline + 1);
    fourth();
    fourth();
    expect(ipc.listenerCount(channel)).toBe(baseline);
    const again = api.onEvent(() => calls.push("again"));
    expect(ipc.listenerCount(channel)).toBe(baseline + 1);
    again();
    expect(ipc.listenerCount(channel)).toBe(baseline);
});

test("preload dispatch snapshots listeners that resubscribe during an event", async () => {
    const { ipc, api } = await eventFixture();
    const event = { type: "window_shown", shown: true } as unknown as DesktopEvent;
    const calls: string[] = [];
    let count = 0;
    let unsubscribe = (): void => {};
    const resubscribe = (): void => {
        calls.push("resubscribe");
        count++;
        if (count < 3) {
            unsubscribe();
            unsubscribe = api.onEvent(resubscribe);
        }
    };
    unsubscribe = api.onEvent(resubscribe);
    const other = api.onEvent(() => { calls.push("other"); });
    try {
        ipc.emit("vera:event", {}, event);
        expect(calls).toEqual(["resubscribe", "other"]);
        calls.length = 0;
        ipc.emit("vera:event", {}, event);
        expect(calls).toEqual(["other", "resubscribe"]);
    } finally {
        unsubscribe();
        other();
    }
});

test("@core arc bridge rejects malformed arguments and replies", () => {
    for (const name of desktopArcOperations) expect(isArcArgument({ name, params: {} })).toBe(true);
    for (const name of arcOperationNames.filter((operation) => !(desktopArcOperations as readonly string[]).includes(operation))) {
        expect(isArcArgument({ name, params: {} })).toBe(false);
    }
    expect(isArcArgument({ name: "list_ready", params: { options: { limit: 2 } } })).toBe(true);
    expect(isArcArgument({ name: "list_task_details", params: { options: { state: "open", limit: 2 } } })).toBe(true);
    expect(isArcArgument({ name: "invented", params: {} })).toBe(false);
    expect(isArcArgument({ name: "status", params: [] })).toBe(false);
    expect(isArcArgument({ name: "status", params: { data: "x".repeat(64 * 1024 * 1024 + 1) } })).toBe(false);
    expect(parseArcReply("status", { ok: true, result: { state: "ready" } }).ok).toBe(false);
    expect(parseArcReply("status", { ok: true, result: { state: "ready", account: "a", place: "b" } }).ok).toBe(true);
    expect(parseArcReply("status", { ok: true, result: { state: "ready", account: "a", place: "b" } })).toEqual({ ok: true, result: { state: "ready", account: "a", place: "b" } });
    expect(parseArcReply("status", { ok: true, result: { state: "unavailable", reason: "offline" } }).ok).toBe(true);
    expect(parseArcReply("list_tasks", { ok: true, result: { items: [], nextCursor: null } }).ok).toBe(true);
    expect(parseArcReply("list_ready", { ok: true, result: { items: [], nextCursor: null } }).ok).toBe(true);
    expect(parseArcReply("list_tasks", { ok: true, result: { items: Array(201).fill({}), nextCursor: null } }).ok).toBe(false);
    for (const name of ["add_dependency", "remove_dependency", "delete_saved_filter", "save_health_report", "clear_health_mark"] as const) {
        expect(parseArcReply(name, { ok: true, result: null }).ok).toBe(true);
        expect(parseArcReply(name, { ok: true, result: {} }).ok).toBe(false);
    }
    const groups = { groups: [{ key: 1, count: 2, label: "Fleet" }, { key: null, count: 1, label: null }], nextCursor: null };
    expect(parseArcReply("count_tasks", { ok: true, result: groups }).ok).toBe(true);
    expect(parseArcReply("count_todos", { ok: true, result: { groups: [], nextCursor: null } }).ok).toBe(true);
    expect(parseArcReply("count_tasks", { ok: true, result: { ...groups, groups: [{ key: 1, count: -1 }] } }).ok).toBe(false);
    expect(parseArcReply("project_progress", { ok: true, result: [{ project: 1, total: 2, done: 1 }] }).ok).toBe(true);
    expect(parseArcReply("project_progress", { ok: true, result: [{ project: 1, total: 2, done: 3 }] }).ok).toBe(false);
    expect(parseArcReply("status", { ok: false, code: "invented", message: "bad" }).ok).toBe(false);
});

test("@core arc bridge validates queue results", () => {
    for (const name of ["enqueue_task", "dequeue_task", "move_queue_task", "move_queue_task_to"] as const) {
        expect(parseArcReply(name, { ok: true, result: null }).ok).toBe(true);
        expect(parseArcReply(name, { ok: true, result: {} }).ok).toBe(false);
    }
    expect(parseArcReply("is_queued", { ok: true, result: true }).ok).toBe(true);
    expect(parseArcReply("is_queued", { ok: true, result: null }).ok).toBe(false);
    expect(parseArcReply("list_queue", { ok: true, result: { items: [], nextCursor: null } }).ok).toBe(true);
    expect(parseArcReply("list_queue", { ok: true, result: { items: [], nextCursor: 2 } }).ok).toBe(false);
});

test("arc bridge validates recreation status", () => {
    const status = { state: "ready", account: "crow", place: "mbp", recreatedAt: "2026-01-01T00:00:00.000Z", recreatedThisRun: false };
    expect(parseArcReply("status", { ok: true, result: status }).ok).toBe(true);
    expect(parseArcReply("status", { ok: true, result: { ...status, recreatedAt: null } }).ok).toBe(true);
    expect(parseArcReply("status", { ok: true, result: { ...status, recreatedAt: "invalid" } }).ok).toBe(false);
    expect(parseArcReply("status", { ok: true, result: { ...status, recreatedThisRun: 1 } }).ok).toBe(false);
});

test("@core arc bridge refuses host-only operations before connecting", async () => {
    const refused = arcOperationNames.filter((name) => !(desktopArcOperations as readonly string[]).includes(name)).sort();
    expect(refused).toEqual(["ask_health", "export", "import", "resolve_task_ref", "set_place"]);
    for (const name of refused) {
        expect(isArcArgument({ name, params: {} })).toBe(false);
        const result = await callArc(undefined, name as never, {});
        expect(result).toEqual({ ok: false, code: "invalid_request", message: "Invalid Arc request" });
    }
});

test("@core arc bridge permits session recording and its null reply", async () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-bridge-session-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "nash", place: "mbp" });
    try {
        const task = store.createTask({ title: "Task" });
        const params = { ref: task.id, session_id: "session-a" };
        const ports = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
        expect(isArcArgument({ name: "record_session", params })).toBe(true);
        expect(await callArc(undefined, "record_session", params)).toMatchObject({ code: "unavailable" });
        const result = runArcOperation(ports, "record_session", params);
        expect(parseArcReply("record_session", { ok: true, result })).toEqual({ ok: true, result: null });
        expect(parseArcReply("record_session", { ok: true, result: {} }).ok).toBe(false);
        expect(store.listTaskSessions(task.id).items).toMatchObject([{ sessionId: "session-a" }]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core arc bridge validates epic replies", () => {
    const epic = { key: 1, place: "mbp", project: 2, projectName: "Work", name: "Launch", brief: "", status: "planned",
        targetDate: null, createdAt: "now", updatedAt: "now", archivedAt: null };
    const progress = { epic: 1, total: 3, done: 1, open: 1, blocked: 1, percentDone: 33 };
    expect(parseArcReply("list_epics", { ok: true, result: { items: [epic], nextCursor: null } }).ok).toBe(true);
    expect(parseArcReply("list_epics", { ok: true, result: { items: Array(201).fill(epic), nextCursor: null } }).ok).toBe(false);
    expect(parseArcReply("list_epics", { ok: true, result: { items: [epic], nextCursor: 1 } }).ok).toBe(false);
    for (const name of ["get_epic", "create_epic", "update_epic", "archive_epic", "unarchive_epic"] as const) {
        expect(isArcArgument({ name, params: {} })).toBe(true);
        expect(parseArcReply(name, { ok: true, result: epic }).ok).toBe(true);
        expect(parseArcReply(name, { ok: true, result: { ...epic, projectName: null } }).ok).toBe(false);
    }
    expect(parseArcReply("get_epic", { ok: true, result: null }).ok).toBe(true);
    expect(parseArcReply("epic_progress", { ok: true, result: [progress] }).ok).toBe(true);
    expect(parseArcReply("epic_progress", { ok: true, result: [{ ...progress, blocked: 2 }] }).ok).toBe(false);
    expect(parseArcReply("epic_progress", { ok: true, result: [{ ...progress, percentDone: 34 }] }).ok).toBe(false);
});

test("@core arc bridge permits recent session lookup and validates its reply", async () => {
    const name = "get_recent_task_session";
    const params = { ref: "mbp-1" };
    const session = { source: "task", sessionId: "session-a", lastAt: "now", workspace: "/work" };
    expect(isArcArgument({ name, params })).toBe(true);
    expect(await callArc(undefined, name, params)).toMatchObject({ code: "unavailable" });
    for (const result of [null, session, { ...session, source: "project", workspace: null }]) {
        expect(parseArcReply(name, { ok: true, result }).ok).toBe(true);
    }
    for (const result of [{}, { ...session, source: "other" }, { ...session, sessionId: 1 },
        { ...session, lastAt: null }, { ...session, workspace: undefined }, { ...session, workspace: 7 }]) {
        expect(parseArcReply(name, { ok: true, result }).ok).toBe(false);
    }
});

test("@core arc bridge validates project count pages", () => {
    const reply = (result: unknown) => parseArcReply("count_projects", { ok: true, result });
    expect(reply({ groups: [{ key: "planned", count: 1 }], nextCursor: null }).ok).toBe(true);
    for (const result of [{}, { groups: [{ key: "planned", count: -1 }], nextCursor: null },
        { groups: [], nextCursor: 1 }, { groups: Array(201).fill({ key: "planned", count: 1 }), nextCursor: null }]) {
        expect(reply(result).ok).toBe(false);
    }
});

test("@core arc bridge validates decorated session pages", () => {
    const session = { sessionId: "session-a", firstAt: "first", lastAt: "last", title: "A session" };
    const page = (items: unknown[], nextCursor: unknown = null) => ({ ok: true, result: { items, nextCursor } });
    expect(parseArcReply("list_task_sessions", page([session, { ...session, title: null }])).ok).toBe(true);
    expect(parseArcReply("list_task_sessions", page(Array(200).fill(session), "next")).ok).toBe(true);
    expect(parseArcReply("list_task_sessions", page(Array(201).fill(session))).ok).toBe(false);
    expect(parseArcReply("list_task_sessions", page([{ ...session, title: undefined }])).ok).toBe(false);
    expect(parseArcReply("list_task_sessions", page([{ ...session, title: 7 }])).ok).toBe(false);
    expect(parseArcReply("list_task_sessions", page([{ ...session, firstAt: null }])).ok).toBe(false);
    expect(parseArcReply("list_task_sessions", page([session], 1)).ok).toBe(false);
});

test("arc bridge validates image operations and their replies", () => {
    const hash = "e".repeat(64);
    expect(isArcArgument({ name: "put_image", params: { data: "iVBORw0KGgo=" } })).toBe(true);
    expect(isArcArgument({ name: "put_image", params: { data: 3 } })).toBe(true);
    expect(isArcArgument({ name: "get_image", params: { name: `${hash}.png` } })).toBe(true);
    const stored = { name: `${hash}.png`, mime: "image/png", size: 12 };
    expect(parseArcReply("put_image", { ok: true, result: stored }).ok).toBe(true);
    expect(parseArcReply("put_image", { ok: true, result: { ...stored, name: "../x.png" } }).ok).toBe(false);
    expect(parseArcReply("put_image", { ok: true, result: { ...stored, mime: "image/svg+xml" } }).ok).toBe(true);
    expect(parseArcReply("put_image", { ok: true, result: { ...stored, size: 0 } }).ok).toBe(false);
    expect(parseArcReply("get_image", { ok: true, result: null }).ok).toBe(true);
    const image = { name: `${hash}.png`, mime: "image/png", dataUrl: "data:image/png;base64,AAAA" };
    expect(parseArcReply("get_image", { ok: true, result: image }).ok).toBe(true);
    expect(parseArcReply("get_image", { ok: true, result: { ...image, dataUrl: "data:image/jpeg;base64,AAAA" } }).ok).toBe(false);
    expect(parseArcReply("get_image", { ok: true, result: { ...image, name: "x.svg" } }).ok).toBe(false);
});

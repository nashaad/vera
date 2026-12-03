import { expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore, parseDue, runIdempotentArcOperation } from "../src/index.ts";
import { runIdempotentWrite } from "../src/idempotency-store.ts";
import { contextOf } from "../src/internal.ts";

function key(time: number, suffix = 1): string {
    const stamp = time.toString(16).padStart(12, "0");
    return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-${suffix.toString(16).padStart(12, "0")}`;
}

test("@core caller input replays a relative due date across midnight", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-caller-input-"));
    const now = Date.parse("2026-11-29T23:59:58.000Z");
    setSystemTime(now);
    const identity = { account: "alice", place: "cloud" };
    const store = openArcStore({ path: join(dir, "arc.db"), ...identity });
    const ports = { store: () => store, identity: () => identity };
    try {
        const task = store.createTask({ title: "Treasure" });
        const callerInput = { name: "due", arguments: { id: task.id, dueAt: "tomorrow", timeZone: "UTC" } };
        const options = { key: key(now), subject: "alice", callerInput };
        const dueAt = () => parseDue("tomorrow", { now: new Date(), timeZone: "UTC" });
        const firstDue = dueAt();
        const first = runIdempotentArcOperation(ports, "update_task", { ref: task.id, patch: { dueAt: firstDue } }, options);
        expect(first).toMatchObject({ id: task.id, dueAt: firstDue });
        setSystemTime(now + 3000);
        const secondDue = dueAt();
        expect(secondDue).not.toBe(firstDue);
        const replay = runIdempotentArcOperation(ports, "update_task", { ref: task.id, patch: { dueAt: secondDue } }, options);
        expect(replay).toEqual(first);
        expect(store.getTask(task.id)?.dueAt).toBe(firstDue);
        const otherInput = { ...callerInput, arguments: { ...callerInput.arguments, dueAt: "today" } };
        expect(runIdempotentArcOperation(ports, "update_task", { ref: task.id, patch: { dueAt: firstDue } }, {
            ...options, callerInput: otherInput,
        })).toMatchObject({ code: "conflict" });
    } finally {
        store.close();
        setSystemTime();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core keyed object properties with undefined match absent properties", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-undefined-input-"));
    const identity = { account: "alice", place: "mbp" };
    const store = openArcStore({ path: join(dir, "arc.db"), ...identity });
    const ports = { store: () => store, identity: () => identity };
    try {
        const options = { key: key(Date.now()), subject: "alice", callerInput: { input: { title: "Crow", topic: undefined } } };
        const first = runIdempotentArcOperation(ports, "create_task", { input: { title: "Crow", topic: undefined } }, options);
        expect(first).toHaveProperty("id");
        const replay = runIdempotentArcOperation(ports, "create_task", { input: { title: "Crow" } }, {
            ...options, callerInput: { input: { title: "Crow" } },
        });
        expect(replay).toEqual(first);
        expect(store.listTasks().items).toHaveLength(1);
        expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Crow", topic: null } }, options)).toEqual(first);
        expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Crow" } }, {
            ...options, callerInput: { input: { title: "Crow", topic: null } },
        })).toMatchObject({ code: "conflict" });
        const direct = { key: key(Date.now(), 2), subject: "alice" };
        const created = runIdempotentArcOperation(ports, "create_task", { input: { title: "Raven", topic: undefined } }, direct);
        expect(created).toHaveProperty("id");
        expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Raven" } }, direct)).toEqual(created);
        expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Raven", topic: null as never } }, direct)).toMatchObject({ code: "conflict" });
        const hidden = Object.defineProperty({ title: "Hidden" }, "topic", { value: undefined });
        expect(runIdempotentArcOperation(ports, "create_task", { input: hidden }, {
            key: key(Date.now(), 3), subject: "alice",
        })).toMatchObject({ code: "invalid_request" });
        expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Invalid" } }, {
            key: key(Date.now(), 4), subject: "alice", callerInput: [undefined],
        })).toMatchObject({ code: "invalid_request" });
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core replay fills each missing epic field without changing the saved reply", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-partial-replay-"));
    const path = join(dir, "arc.db");
    const identity = { account: "alice", place: "cloud" };
    const store = openArcStore({ path, ...identity });
    const ports = { store: () => store, identity: () => identity };
    const db = new Database(path, { readonly: true });
    try {
        const project = store.createProject({ name: "Fleet" });
        const epic = store.createEpic({ name: "Launch", project: project.key });
        for (const [index, field] of (["epic", "epicName"] as const).entries()) {
            const input = { epic: epic.key, title: `Chart ${index}` };
            const params = { input };
            const options = { key: key(Date.now(), index + 1), subject: "alice" };
            const requestHash = createHash("sha256").update("create_task\0").update(JSON.stringify(params)).digest("hex");
            const first = runIdempotentWrite(contextOf(store), { ...options, requestHash }, () => {
                const reply: Record<string, unknown> = { ...store.createTask(input) };
                delete reply[field];
                return reply;
            });
            const saved = db.query("SELECT * FROM idempotent_writes WHERE key = ?").get(options.key);
            const replay = runIdempotentArcOperation(ports, "create_task", params, options);
            expect<unknown>(replay).toEqual({ ...(first as object), [field]: null });
            expect(db.query("SELECT * FROM idempotent_writes WHERE key = ?").get(options.key)).toEqual(saved);
        }
    } finally {
        db.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core structural limits reject without writing and keyed writes replay", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-structural-limit-"));
    const file = join(dir, "arc.db");
    const identity = { account: "alice", place: "cloud" };
    const store = openArcStore({ path: file, ...identity });
    const ports = { store: () => store, identity: () => identity };
    const now = Date.now();
    const db = new Database(file, { readonly: true });
    try {
        let deep: unknown = 0;
        for (let i = 0; i < 33; i++) deep = [deep];
        const wide = Array(50_000).fill(0);
        const params = { input: { title: "Crow" } };
        for (const value of [deep, wide]) {
            for (const callerInput of [undefined, value]) {
                const input = callerInput === undefined ? value : params;
                expect(runIdempotentArcOperation(ports, "create_task", input, {
                    key: key(now), subject: "alice", callerInput,
                })).toMatchObject({ code: "too_large" });
            }
        }
        expect(db.query("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 0 });
        expect(db.query("SELECT count(*) AS n FROM idempotent_writes").get()).toEqual({ n: 0 });
        const options = { key: key(now), subject: "alice", callerInput: params };
        const first = runIdempotentArcOperation(ports, "create_task", params, options);
        expect(first).toHaveProperty("id");
        expect(runIdempotentArcOperation(ports, "create_task", params, options)).toEqual(first);
        expect(db.query("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 1 });
        expect(db.query("SELECT count(*) AS n FROM idempotent_writes").get()).toEqual({ n: 1 });
    } finally {
        db.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core caller input preserves parameter limits and absent-input hashes", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-caller-input-"));
    const file = join(dir, "arc.db");
    const identity = { account: "alice", place: "cloud" };
    const store = openArcStore({ path: file, ...identity });
    const ports = { store: () => store, identity: () => identity };
    const now = Date.now();
    try {
        const tooLarge = { input: { title: "Crow", body: "x".repeat(2 * 1024 * 1024) } };
        const options = { key: key(now), subject: "alice", callerInput: { name: "add", title: "Crow" } };
        expect(runIdempotentArcOperation(ports, "create_task", tooLarge, options)).toMatchObject({ code: "too_large" });
        expect(store.listTasks().items).toHaveLength(0);
        const priorOptions = { ...options, key: key(now, 3) };
        const prior = runIdempotentArcOperation(ports, "create_task", { input: { title: "Original" } }, priorOptions);
        expect(prior).toHaveProperty("id");
        expect(runIdempotentArcOperation(ports, "create_task", tooLarge, priorOptions)).toMatchObject({ code: "too_large" });
        expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Original" } }, priorOptions)).toEqual(prior);
        const params = { input: { title: "Crow" } };
        const plainKey = key(now, 2);
        expect(runIdempotentArcOperation(ports, "create_task", params, { key: plainKey, subject: "alice" })).toHaveProperty("id");
        const db = new Database(file, { readonly: true });
        try {
            const row = db.query<{ request_hash: string }, [string]>("SELECT request_hash FROM idempotent_writes WHERE key = ?").get(plainKey);
            const expected = createHash("sha256").update("create_task\0").update(JSON.stringify(params)).digest("hex");
            expect(row?.request_hash).toBe(expected);
        } finally {
            db.close();
        }
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

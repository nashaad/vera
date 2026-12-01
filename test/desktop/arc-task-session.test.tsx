import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { TaskSessionControl, taskSessionDraft } from "../../clients/ui/src/pages/arc/task/TaskSessionButton.tsx";
import { registerArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import type { SessionRoute } from "../../clients/ui/src/pages/routes.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { takeDraft } from "../../clients/ui/src/session/drafts.ts";

interface Recent {
    source: "task" | "project";
    sessionId: string;
    lastAt: string;
    workspace: string | null;
}

interface Fixture {
    recent: Recent | null;
    chosen: string | undefined;
    chooseWait?: Promise<string | undefined>;
    exists: boolean;
    lookupError: boolean;
    lookupWait?: Promise<void>;
    folderError: boolean;
    linkFailures: number;
    createFailure: boolean;
    createThrow: boolean;
    createWait?: Promise<void>;
    calls: Array<{ name: string; value?: unknown }>;
    routes: SessionRoute[];
}

let cleanup: (() => Promise<void>) | undefined;
let releaseDraft: (() => void) | undefined;

afterEach(async () => {
    releaseDraft?.();
    releaseDraft = undefined;
    await cleanup?.();
    cleanup = undefined;
    takeDraft("session-1");
});

async function setup() {
    const state: Fixture = {
        recent: null, chosen: "/picked", exists: true, lookupError: false, folderError: false,
        linkFailures: 0, createFailure: false, createThrow: false, calls: [], routes: [],
    };
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const bridge = {
        arc: async (name: string, value: unknown) => {
            state.calls.push({ name, value });
            if (name === "get_recent_task_session") {
                await state.lookupWait;
                if (state.lookupError) return { ok: false, code: "unavailable", message: "Lookup unavailable." };
                return { ok: true, result: state.recent };
            }
            if (name === "record_session") {
                if (state.linkFailures > 0) {
                    state.linkFailures -= 1;
                    return { ok: false, code: "unavailable", message: "Link unavailable." };
                }
                return { ok: true, result: null };
            }
            throw new Error("Unexpected request");
        },
        existingFolders: async (folders: readonly string[]) => {
            state.calls.push({ name: "existingFolders", value: folders });
            if (state.folderError) throw new Error("Folder lookup failed.");
            return state.exists ? folders : [];
        },
        chooseFolder: async () => {
            state.calls.push({ name: "chooseFolder" });
            return state.chooseWait ? await state.chooseWait : state.chosen;
        },
        createSession: async (folder: string, mode: string | undefined, notes: boolean) => {
            state.calls.push({ name: "createSession", value: { folder, mode, notes } });
            await state.createWait;
            if (state.createThrow) throw new Error("Connection lost");
            if (state.createFailure) return { ok: false, reason: "Start refused." };
            return { ok: true, agentId: "session-1", workspace: folder };
        },
    } as unknown as DesktopBridge;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    await act(async () => {
        root.render(<TaskSessionControl task={{ id: "crow/mbp/42", title: "Chart the reef" }} bridge={bridge} navigate={(route) => state.routes.push(route)} />);
    });
    cleanup = async () => {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    async function click(label: string) {
        const button = Array.from(container.querySelectorAll("button")).find((item) =>
            item.textContent?.trim() === label || item.getAttribute("aria-label") === label);
        if (!button) throw new Error(`No button: ${label}`);
        await act(async () => { button.click(); });
    }
    return { state, window, container, click };
}

test("@core draft uses the full task ID, title and approved punctuation", () => {
    expect(taskSessionDraft("crow/mbp/42", "Chart the reef")).toBe("Work on Arc task crow/mbp/42: Chart the reef.");
    for (const title of ["Done.", "Ready?", "Go!"]) {
        expect(taskSessionDraft("crow/mbp/42", title)).toBe(`Work on Arc task crow/mbp/42: ${title}`);
    }
});

test("@core task and project candidates use their recorded folder and link before opening", async () => {
    const { state, click } = await setup();
    for (const source of ["task", "project"] as const) {
        state.calls.length = 0;
        state.routes.length = 0;
        state.recent = { source, sessionId: "previous", lastAt: "2026-01-01", workspace: `/${source}` };
        await click("Session");
        expect(state.calls.map((call) => call.name)).toEqual(["get_recent_task_session", "existingFolders", "createSession", "record_session"]);
        expect(state.calls[2]?.value).toEqual({ folder: `/${source}`, mode: undefined, notes: true });
        expect(state.calls[3]?.value).toEqual({ ref: "crow/mbp/42", session_id: "session-1" });
        expect(state.routes[0]).toEqual({ kind: "session", agentId: "session-1", title: "Work on Arc task crow/mbp/42: Chart the reef.", workspace: `/${source}` });
        expect(takeDraft("session-1")).toBe("Work on Arc task crow/mbp/42: Chart the reef.");
    }
});

test("@core missing candidate, session or folder opens the picker, and cancel creates nothing", async () => {
    const { state, click, window, container } = await setup();
    for (const recent of [null, { source: "task" as const, sessionId: "missing", lastAt: "now", workspace: null },
        { source: "project" as const, sessionId: "old", lastAt: "now", workspace: "/gone" }]) {
        state.calls.length = 0;
        state.recent = recent;
        state.exists = false;
        state.chosen = undefined;
        const session = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Session")!;
        session.focus();
        await click("Session");
        expect(window.document.activeElement).toBe(session);
        expect(state.calls.some((call) => call.name === "chooseFolder")).toBe(true);
        expect(state.calls.some((call) => call.name === "createSession")).toBe(false);
        expect(state.routes).toEqual([]);
    }
    state.chosen = "/picked";
    await click("Session");
    expect(state.calls.findLast((call) => call.name === "createSession")?.value).toEqual({ folder: "/picked", mode: undefined, notes: true });
});

test("deferred folder cancellation does not reclaim focus after it moves and blurs", async () => {
    const { state, window, container, click } = await setup();
    let resolve: ((value: string | undefined) => void) | undefined;
    state.chooseWait = new Promise((done) => { resolve = done; });
    const other = window.document.createElement("button");
    window.document.body.appendChild(other);
    const session = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Session")!;
    session.focus();
    await click("Session");
    other.focus();
    expect(window.document.activeElement).toBe(other);
    other.blur();
    expect(window.document.activeElement).toBe(window.document.body);
    await act(async () => { resolve?.(undefined); await state.chooseWait; });
    expect(window.document.activeElement).toBe(window.document.body);
    expect(state.calls.some((call) => call.name === "createSession")).toBe(false);
});

test("failed lookup does not reclaim focus after it moves and blurs", async () => {
    const { state, window, container, click } = await setup();
    let resolve: (() => void) | undefined;
    state.lookupError = true;
    state.lookupWait = new Promise<void>((done) => { resolve = done; });
    const other = window.document.createElement("button");
    window.document.body.appendChild(other);
    const session = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Session")!;
    session.focus();
    await click("Session");
    other.focus();
    other.blur();
    await act(async () => { resolve?.(); await state.lookupWait; });
    expect(window.document.activeElement).toBe(window.document.body);
});

test("@core menu offers This Mac and Another folder, with no remote choice", async () => {
    const { state, container, click, window } = await setup();
    await click("Session menu");
    expect(Array.from(container.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent)).toEqual(["This Mac", "Another folder"]);
    expect(window.document.activeElement?.textContent).toBe("This Mac");
    await act(async () => { window.document.activeElement?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(window.document.activeElement?.textContent).toBe("Another folder");
    await act(async () => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(window.document.activeElement?.getAttribute("aria-label")).toBe("Session menu");
    await click("Session menu");
    await click("Another folder");
    expect(state.calls.map((call) => call.name)).toEqual(["chooseFolder", "createSession", "record_session"]);
    state.calls.length = 0;
    await click("Session menu");
    await click("This Mac");
    expect(state.calls[0]?.name).toBe("get_recent_task_session");
});

test("@core lookup errors start nothing and unknown creation outcomes do not retry", async () => {
    const { state, container, click, window } = await setup();
    state.lookupError = true;
    const session = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Session")!;
    let resolveLookup: (() => void) | undefined;
    state.lookupWait = new Promise<void>((resolve) => { resolveLookup = resolve; });
    session.focus();
    await click("Session");
    session.disabled = false;
    session.blur();
    session.disabled = true;
    await act(async () => { resolveLookup?.(); await state.lookupWait; });
    state.lookupWait = undefined;
    expect(window.document.activeElement).toBe(session);
    expect(container.textContent).toContain("Lookup unavailable.");
    expect(state.calls.some((call) => call.name === "createSession")).toBe(false);
    state.lookupError = false;
    state.recent = { source: "task", sessionId: "previous", lastAt: "now", workspace: "/old" };
    state.folderError = true;
    await click("Session");
    expect(container.textContent).toContain("Folder lookup failed.");
    expect(state.calls.some((call) => call.name === "createSession")).toBe(false);
    state.folderError = false;
    state.createThrow = true;
    await click("Session");
    expect(container.textContent).toContain("could not confirm whether the session started");
    expect(state.calls.filter((call) => call.name === "createSession")).toHaveLength(1);
    expect(state.calls.some((call) => call.name === "record_session")).toBe(false);
    state.createThrow = false;
    state.createFailure = true;
    await click("Session");
    expect(container.textContent).toContain("Start refused.");
    expect(container.textContent).toContain("response was lost");
});

test("@core link failure keeps the created session and retries the same ID", async () => {
    const { state, container, click } = await setup();
    state.linkFailures = 1;
    await click("Session");
    expect(container.textContent).toContain("Link unavailable.");
    expect(state.routes).toEqual([]);
    expect(takeDraft("session-1")).toBe("Work on Arc task crow/mbp/42: Chart the reef.");
    await click("Retry link");
    expect(state.calls.filter((call) => call.name === "createSession")).toHaveLength(1);
    expect(state.calls.filter((call) => call.name === "record_session").map((call) => call.value)).toEqual([
        { ref: "crow/mbp/42", session_id: "session-1" }, { ref: "crow/mbp/42", session_id: "session-1" },
    ]);
    expect(state.routes[0]?.agentId).toBe("session-1");
});

test("@core open session remains available after a failed link", async () => {
    const { state, click } = await setup();
    state.linkFailures = 1;
    await click("Session");
    await click("Open session");
    expect(state.routes[0]?.agentId).toBe("session-1");
    expect(takeDraft("session-1")).toBe("Work on Arc task crow/mbp/42: Chart the reef.");
});

test("@core picker precedes the dirty warning and no session starts until discard", async () => {
    const { state, click, container } = await setup();
    let dirty = true;
    releaseDraft = registerArcDraft({ isDirty: () => dirty, isSaving: () => false, discard: () => { dirty = false; } });
    await click("Session");
    expect(state.calls.map((call) => call.name)).toEqual(["get_recent_task_session", "chooseFolder"]);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    await click("Keep editing");
    expect(dirty).toBe(true);
    expect(state.calls.some((call) => call.name === "createSession")).toBe(false);
    await click("Session");
    await click("Discard changes");
    expect(dirty).toBe(false);
    expect(state.calls.map((call) => call.name)).toEqual([
        "get_recent_task_session", "chooseFolder", "get_recent_task_session", "chooseFolder", "createSession", "record_session",
    ]);
});

test("@core duplicate presses are disabled while creation is pending", async () => {
    const { state, click, container } = await setup();
    let resolve: (() => void) | undefined;
    state.createWait = new Promise<void>((done) => { resolve = done; });
    await click("Session");
    expect((Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Session"))?.disabled).toBe(true);
    await click("Session");
    expect(state.calls.filter((call) => call.name === "createSession")).toHaveLength(1);
    await act(async () => { resolve?.(); await state.createWait; });
    expect(state.calls.filter((call) => call.name === "record_session")).toHaveLength(1);
});

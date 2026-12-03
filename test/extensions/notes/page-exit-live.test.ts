import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

interface RequestContext {
    signal: AbortSignal;
    origin: { kind: string; extensionId: string; pageId: string };
}

type RequestHandler = (payload: JsonValue, context: RequestContext) => unknown | Promise<unknown>;
type RouteHandler = (request: Request, url: URL) => Response | Promise<Response>;

interface RecordedRequest {
    name: string;
    payload: Record<string, unknown>;
    keepalive: boolean;
    bytes: number;
}

interface Fixture {
    id: string;
    note: NoteView;
    editor: EditorView;
    calls: RecordedRequest[];
    post: (name: string, payload: JsonValue) => Promise<any>;
    started: Promise<void>;
    release: () => void;
}

async function settle(): Promise<void> {
    for (let index = 0; index < 100; index++) await Promise.resolve();
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
    for (let index = 0; index < 100; index++) {
        if (await check()) return;
        await Bun.sleep(10);
    }
    throw new Error("Timed out waiting for the note save.");
}

async function withPage(text: string, gate: "before" | "after" | "leavingAfter" | "none", run: (fixture: Fixture) => Promise<void>): Promise<void> {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-page-exit-"));
    const handlers = new Map<string, RequestHandler>();
    const routes = new Map<string, RouteHandler>();
    const originalFetch = globalThis.fetch;
    let closeRuntime: (() => void | Promise<void>) | undefined;
    let closePage: (() => Promise<void>) | undefined;
    let note: NoteView | undefined;
    let release!: () => void;
    let markStarted!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const calls: RecordedRequest[] = [];
    let delayed = false;
    try {
        const runtimeModule = "../../../extensions/notes/extension.ts";
        const pageModule = "../../../extensions/notes/page-server.ts";
        const fakeModule = "./notes-process-fake.ts";
        const [{ activate }, { activatePage }, { fakeNotesHost }] = await Promise.all([import(runtimeModule), import(pageModule), import(fakeModule)]);
        activate({
            storage: { profile: root, machine: root },
            onDispose: (callback: () => void | Promise<void>) => { closeRuntime = callback; },
            requests: { handle: (name: string, handler: RequestHandler) => handlers.set(name, handler) },
        } as never);
        closePage = activatePage({
            storage: { profile: root, machine: root },
            route: (name: string, handler: RouteHandler) => routes.set(name, handler),
            host: fakeNotesHost(async (name: string, payload: JsonValue) => {
                const input = payload as Record<string, unknown>;
                const wait = name === "save" && input.editor !== undefined && !delayed && gate !== "none"
                    && (gate !== "leavingAfter" || input.change !== undefined);
                if (wait) {
                    delayed = true;
                    if (gate === "before") { markStarted(); await blocked; }
                }
                const result = await handlers.get(name)!(payload, {
                    signal: AbortSignal.timeout(30_000),
                    origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
                });
                if (wait && (gate === "after" || gate === "leavingAfter")) { markStarted(); await blocked; }
                return result;
            }),
        } as never);
        const post = async (name: string, payload: JsonValue): Promise<any> => {
            const request = new Request(`http://notes.test/${name}`, { method: "POST", body: JSON.stringify(payload) });
            const response = await routes.get(name)!(request, new URL(request.url));
            if (!response.ok) throw new Error(`${name}: ${response.status} ${await response.text()}`);
            return response.json();
        };
        const created = await post("create", { title: "Chart", text });
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
            const url = new URL(request.url);
            const name = url.pathname.slice(1);
            if (name === "save" || name === "rename") {
                const body = String(init?.body ?? "");
                calls.push({ name, payload: JSON.parse(body), keepalive: init?.keepalive === true, bytes: new TextEncoder().encode(body).length });
            }
            const route = routes.get(name);
            if (route === undefined) throw new Error(`Unexpected route: ${name}`);
            return route(request, url);
        }) as typeof fetch;
        const api = new NotesApi("http://notes.test/");
        note = new NoteView(api, created.id, { title: "Chart", text, rev: 1 }, () => {}, new FakeDesktop(), {
            pollTiming: {
                now: () => 0,
                setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
                clearTimer: () => {},
            },
        });
        document.body.append(note.element);
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
        if (editor === null || editor === undefined) throw new Error("Editor not found.");
        await run({ id: created.id, note, editor, calls, post, started, release });
    } finally {
        release();
        await settle();
        note?.destroy();
        await closePage?.();
        await closeRuntime?.();
        globalThis.fetch = originalFetch;
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
}

for (const gate of ["before", "after"] as const) {
    test(`@core leaving preserves later typing when the first save is delayed ${gate} the write`, async () => {
        await withPage("crow\n", gate, async ({ id, note, editor, calls, post, started, release }) => {
            editor.dispatch({ changes: { from: 4, insert: " sails" } });
            const first = note.flush();
            await started;
            editor.dispatch({ changes: { from: editor.state.doc.line(1).to, insert: " north" } });
            note.leave();
            await waitFor(async () => (await post("read", { id })).text === "crow sails north\n");
            release();
            await first;
            await settle();
            expect(editor.state.doc.toString()).toBe("crow sails north\n");
            expect((await post("read", { id })).text).toBe("crow sails north\n");
            expect((await post("conflicts", { id, state: "open" })).conflicts).toEqual([]);
            const saves = calls.filter(call => call.name === "save");
            expect(saves).toHaveLength(2);
            expect(saves[1]!.keepalive).toBe(true);
            expect(saves[1]!.payload).toHaveProperty("change");
            expect(saves[1]!.payload).toHaveProperty("in_flight");
            expect(saves[1]!.payload).not.toHaveProperty("text");
        });
    });
}

test("@core leaving after an in-flight remote conflict preserves the newer draft", async () => {
    await withPage("crow\n\nmap\n", "after", async ({ id, note, editor, post, started, release }) => {
        await post("save", { id, base_rev: 1, text: "raven\n\nmap\n" });
        editor.dispatch({ changes: { from: 0, to: 4, insert: "pirate" } });
        const first = note.flush();
        await started;
        editor.dispatch({ changes: { from: editor.state.doc.line(1).to, insert: " crew" } });
        note.leave();
        await waitFor(async () => {
            const conflicts = (await post("conflicts", { id, state: "open" })).conflicts as Array<{ mine: string }>;
            return conflicts.some(conflict => conflict.mine.includes("pirate crew"));
        });
        release();
        await first;
        expect((await post("read", { id })).text).toContain("raven");
        const conflicts = (await post("conflicts", { id, state: "open" })).conflicts as Array<{ mine: string }>;
        expect(conflicts.some(conflict => conflict.mine.includes("pirate crew"))).toBe(true);
    });
});

test("@core typing after a hidden save drains before an explicit flush returns", async () => {
    await withPage("crow\n", "after", async ({ id, note, editor, calls, post, started, release }) => {
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        note.hidden();
        await started;
        note.hidden();
        expect(calls.filter(call => call.name === "save")).toHaveLength(1);
        expect(calls[0]!.payload).toHaveProperty("text");
        editor.dispatch({ changes: { from: editor.state.doc.line(1).to, insert: " north" } });
        const flushed = note.flush();
        release();
        expect(await flushed).toBe(true);
        expect((await post("read", { id })).text).toBe("crow sails north\n");
        expect(editor.state.doc.toString()).toBe("crow sails north\n");
        expect((await post("conflicts", { id, state: "open" })).conflicts).toEqual([]);
    });
});

test("@core leaving sends a changed title separately with keepalive", async () => {
    await withPage("crow\n", "none", async ({ id, note, calls, post }) => {
        const input = note.element.querySelector<HTMLInputElement>(".notes-title")!;
        input.value = "New chart";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        note.leave();
        await waitFor(async () => (await post("read", { id })).title === "New chart");
        const renames = calls.filter(call => call.name === "rename");
        expect(renames).toHaveLength(1);
        expect(renames[0]!.keepalive).toBe(true);
        expect(renames[0]!.payload.title).toBe("New chart");
    });
});

test("@core a small edit to a large note has a small keepalive body", async () => {
    const text = `${"x".repeat(200_000)}\n`;
    await withPage(text, "none", async ({ id, note, editor, calls, post }) => {
        editor.dispatch({ changes: { from: 200_000, insert: " crow" } });
        note.leave();
        await waitFor(async () => (await post("read", { id })).text === `${"x".repeat(200_000)} crow\n`);
        const save = calls.find(call => call.name === "save");
        expect(save?.keepalive).toBe(true);
        expect(save!.bytes).toBeLessThan(1024);
        expect(save!.payload).toHaveProperty("change");
        expect(save!.payload).not.toHaveProperty("text");
    });
});

import { describe, expect, test } from "bun:test";
import { setupAnnexFileSave } from "../../clients/ui/src/views/useAnnexFileSave.ts";
import { ExtensionPage } from "../../clients/ui/src/pages/ExtensionPage.tsx";

const origin = "http://localhost:3000";
const id = "11111111-1111-4111-8111-111111111111";

function fixture() {
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const posts: any[] = [];
    const cancelled: string[] = [];
    const completed: string[] = [];
    let listener: ((event: MessageEvent) => void) | undefined;
    let generation = 0;
    let begins = 0;
    let allow = true;
    let failure: string | undefined;
    let hidden = false;
    const child = { postMessage: (value: unknown) => posts.push(value) };
    const element = { isConnected: true, contentWindow: child, closest: () => hidden ? {} : null, getBoundingClientRect: () => ({ x: 1, y: 2, width: 30, height: 40 }) };
    const document = { visibilityState: "visible", activeElement: element, addEventListener() {}, removeEventListener() {} };
    const bridge = {
        verifyAnnexFrame: async () => ({ identity: "1:1", generation, documentGeneration: generation }),
        beginAnnexFileSave: async () => { begins++; if (!allow) throw new Error("no gesture"); return "secret"; },
        completeAnnexFileSave: async (_ticket: string, url: string) => { if (failure !== undefined) throw new Error(failure); completed.push(url); },
        cancelAnnexFileSave: async (ticket: string) => { cancelled.push(ticket); },
    };
    Object.defineProperty(globalThis, "window", { configurable: true, value: { veraDesktop: bridge, addEventListener: (_: string, fn: typeof listener) => { listener = fn; }, removeEventListener() {} } });
    Object.defineProperty(globalThis, "document", { configurable: true, value: document });
    const loaded = { current: () => {} };
    const cleanup = setupAnnexFileSave({ current: element as unknown as HTMLIFrameElement }, `${origin}/`, "/x/crow/loot", "/x/crow/loot", "pane-context-crow", true, loaded)!;
    return {
        posts, cancelled, completed, child, loaded,
        begins: () => begins,
        noGesture: () => { allow = false; },
        failCompletion: (reason: string) => { failure = reason; },
        hide: () => { hidden = true; },
        navigate: () => { generation++; },
        send(kind: string, extra: object = {}, source: unknown = child, from = origin) { listener?.({ source, origin: from, data: { channel: "vera-pane-save-v1", id, kind, ...extra } } as MessageEvent); },
        cleanup() { cleanup(); if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window"); if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document"); },
    };
}

async function flush() { for (let i = 0; i < 15; i++) await Promise.resolve(); }

describe("annex save renderer", () => {
    test("sidebar extension pages enable the visible frame save bridge", () => {
        const page = ExtensionPage({ route: { kind: "extension", path: "/x/crow/loot", title: "Loot" } });
        expect(page.props.visible).toBe(true);
        expect(page.props.path).toBe("/x/crow/loot");
    });
    test("authenticates source and origin and keeps the ticket in the parent", async () => {
        const f = fixture();
        try {
            f.send("begin", { name: "map" }, {}, origin);
            f.send("begin", { name: "map" }, f.child, "http://evil.test");
            expect(f.begins()).toBe(0);
            f.send("begin", { name: "map" });
            await flush();
            expect(f.posts).toEqual([{ channel: "vera-pane-save-v1", id, kind: "ready" }]);
            f.send("prepared", { url: `${origin}/x/crow/loot/api/export` });
            await flush();
            expect(f.completed).toEqual([`${origin}/x/crow/loot/api/export`]);
            expect(f.posts.at(-1).kind).toBe("saved");
        } finally { f.cleanup(); }
    });
    test("navigation cancels a ticket and refuses completion", async () => {
        const f = fixture();
        try {
            f.send("begin", { name: "map" }); await flush();
            f.navigate();
            f.send("prepared", { url: `${origin}/x/crow/loot/api/export` }); await flush();
            expect(f.cancelled).toEqual(["secret"]);
            expect(f.completed).toEqual([]);
        } finally { f.cleanup(); }
    });
    test("hidden frames do not start a save and disposal cancels a ticket", async () => {
        const f = fixture();
        f.hide();
        f.send("begin", { name: "map" });
        expect(f.begins()).toBe(0);
        f.cleanup();
        const other = fixture();
        other.send("begin", { name: "map" });
        await flush();
        other.cleanup();
        expect(other.cancelled).toEqual(["secret"]);
    });
    test("worker failures do not send their reason to the page", async () => {
        const f = fixture();
        try {
            f.failCompletion("private transfer reason");
            f.send("begin", { name: "map" }); await flush();
            f.send("prepared", { url: `${origin}/x/crow/loot/api/export` }); await flush();
            expect(f.posts.at(-1)).toEqual({ channel: "vera-pane-save-v1", id, kind: "error", error: "This file could not be saved." });
        } finally { f.cleanup(); }
    });
    test("main rejects a request without a gesture", async () => {
        const f = fixture();
        try {
            f.noGesture(); f.send("begin", { name: "map" }); await flush();
            expect(f.posts.at(-1).kind).toBe("error");
            expect(f.posts.at(-1).error).toBe("This file could not be saved.");
            expect(f.completed).toEqual([]);
        } finally { f.cleanup(); }
    });
});

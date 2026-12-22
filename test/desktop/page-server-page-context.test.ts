import { describe, expect, test } from "bun:test";

import { setupDesktopPageContext } from "../../clients/page-server/desktop-page-context.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";

interface Posted {
    readonly data: Record<string, unknown>;
    readonly origin: string;
}

interface FakeDocument { title: string; head: object; documentElement: object }

function titledFrame(baseline: string) {
    const made = frame();
    const document: FakeDocument = { title: baseline, head: {}, documentElement: {} };
    let notify: () => void = () => {};
    const previous = globalThis.MutationObserver;
    globalThis.MutationObserver = class { constructor(callback: () => void) { notify = callback; } observe() {} disconnect() {} } as unknown as typeof MutationObserver;
    (made.target as unknown as { document: FakeDocument }).document = document;
    const context = setupDesktopPageContext(made.target);
    globalThis.MutationObserver = previous;
    return { ...made, context, retitle: (title: string) => { document.title = title; notify(); } };
}

function frame() {
    const posts: Posted[] = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const parent = { postMessage: (data: Record<string, unknown>, origin: string) => posts.push({ data, origin }) };
    const target = {
        parent,
        location: { href: "http://localhost/x/crow/loot" },
        addEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
        removeEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
    } as unknown as Window;
    const send = (kind: string, fields: Record<string, unknown> = {}, origin = "file://", source: unknown = parent, channel = "vera-pane-context-v1"): void => {
        const event = { source, origin, data: { channel, kind, ...fields } } as MessageEvent;
        for (const listener of listeners) listener(event);
    };
    return { posts, target, send };
}

async function flush(): Promise<void> {
    for (let index = 0; index < 8; index++) await Promise.resolve();
}

describe("page server page context", () => {
    test("save runs preparation only after approval and never receives a ticket", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        let prepared = false;
        const result = context.desktop.saveFile("map.zip", async () => { prepared = true; return "/x/crow/loot/api/export"; });
        const id = posts.at(-1)?.data.id;
        expect(prepared).toBe(false);
        send("ready", { id }, "https://evil.test", undefined, "vera-pane-save-v1");
        await flush();
        expect(prepared).toBe(false);
        send("ready", { id }, "file://", undefined, "vera-pane-save-v1");
        await flush();
        expect(posts.at(-1)?.data).toEqual({ channel: "vera-pane-save-v1", kind: "prepared", id, url: "http://localhost/x/crow/loot/api/export" });
        send("saved", { id }, "file://", undefined, "vera-pane-save-v1");
        expect(await result).toBe("saved");
        context.dispose();
    });

    test("save errors sent by the parent do not expose internal reasons", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        const result = context.desktop.saveFile("map.zip", async () => "/x/crow/loot/api/export");
        const id = posts.at(-1)?.data.id;
        send("error", { id, error: "private transfer reason" }, "file://", undefined, "vera-pane-save-v1");
        await expect(result).rejects.toThrow("This file could not be saved.");
        context.dispose();
    });

    test("save cancellation and preparation errors settle and cancel", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        const cancelled = context.desktop.saveFile("map", async () => { throw new Error("unexpected"); });
        let id = posts.at(-1)?.data.id;
        send("cancelled", { id }, "file://", undefined, "vera-pane-save-v1");
        expect(await cancelled).toBe("cancelled");
        const failed = context.desktop.saveFile("map", async () => { throw new Error("preparation failed"); });
        id = posts.at(-1)?.data.id;
        send("ready", { id }, "file://", undefined, "vera-pane-save-v1");
        await expect(failed).rejects.toThrow("preparation failed");
        expect(posts.at(-1)?.data).toEqual({ channel: "vera-pane-save-v1", kind: "cancel", id });
        const disposed = context.desktop.saveFile("map", async () => "api/export");
        context.dispose();
        await expect(disposed).rejects.toThrow("disposed");
    });

    test("save waits for the dialog before starting its timeout", async () => {
        const original = globalThis.setTimeout;
        let timeout: (() => void) | undefined;
        let delay: number | undefined;
        globalThis.setTimeout = ((callback: () => void, ms: number) => { timeout = callback; delay = ms; return 1; }) as typeof setTimeout;
        try {
            const { posts, target, send } = frame();
            const context = setupDesktopPageContext(target);
            const result = context.desktop.saveFile("map", async () => "/x/crow/loot/api/export");
            const id = posts.at(-1)?.data.id;
            expect(timeout).toBeUndefined();
            send("ready", { id }, "file://", undefined, "vera-pane-save-v1");
            expect(delay).toBe(120_000);
            timeout?.();
            await expect(result).rejects.toThrow("timed out");
            expect(posts.at(-1)?.data.kind).toBe("cancel");
            context.dispose();
        } finally { globalThis.setTimeout = original; }
    });

    test("standalone file saving rejects", async () => {
        const target = {} as Window;
        Object.assign(target, { parent: target, addEventListener() {}, removeEventListener() {} });
        const context = setupDesktopPageContext(target);
        await expect(context.desktop.saveFile("map", async () => "api/export")).rejects.toThrow("unavailable");
        context.dispose();
    });
    test("@core accepts only the desktop parent and responds without sending a message", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        context.desktop.setContextProvider(() => ({ label: "note", text: "Crow's map" }));
        send("hello", { token: "first" }, "null");
        send("hello", { token: "first" }, "https://example.test");
        send("hello", { token: "first" }, "file://", {});
        expect(posts.map((post) => post.data.kind)).toEqual(["available"]);
        send("hello", { token: "second" });
        expect(posts.at(-1)).toEqual({ data: { channel: "vera-pane-context-v1", kind: "ready", token: "second", hasContext: true }, origin: "file://" });
        send("get", { token: "wrong", id: "bad" });
        send("get", { token: "second", id: "one" });
        await flush();
        expect(posts.at(-1)?.data).toEqual({ channel: "vera-pane-context-v1", kind: "result", token: "second", id: "one", item: { label: "note", text: "Crow's map" } });
        context.desktop.offerDraft("Help me plan this");
        expect(posts.at(-1)?.data).toEqual({ channel: "vera-pane-context-v1", kind: "draft", token: "second", text: "Help me plan this" });
        context.dispose();
    });

    test("@core reports draft availability only from the current trusted desktop handshake", () => {
        const { target, send } = frame();
        const context = setupDesktopPageContext(target);
        const changes: boolean[] = [];
        const unsubscribe = context.desktop.subscribeDraftAvailability((available) => changes.push(available));
        expect(changes).toEqual([false]);
        send("hello", { token: "fake", draftAvailable: true }, "https://example.test");
        send("hello", { token: "fake", draftAvailable: true }, "file://", {});
        expect(changes).toEqual([false]);
        send("hello", { token: "one", draftAvailable: true });
        send("disconnect", { token: "wrong" });
        expect(changes).toEqual([false, true]);
        send("hello", { token: "two", draftAvailable: false });
        send("disconnect", { token: "one" });
        expect(changes).toEqual([false, true, false]);
        send("hello", { token: "three", draftAvailable: true });
        send("disconnect", { token: "three" });
        expect(changes).toEqual([false, true, false, true, false]);
        send("hello", { token: "four", draftAvailable: true });
        unsubscribe();
        context.dispose();
        expect(changes).toEqual([false, true, false, true, false, true]);
        const afterDispose: boolean[] = [];
        context.desktop.subscribeDraftAvailability((available) => afterDispose.push(available));
        expect(afterDispose).toEqual([false]);
    });

    test("page opening accepts only the trusted reply and cancels on disconnect", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        send("hello", { token: "token" });
        expect(await context.desktop.openPage({ extensionId: "vera.notes", pageId: "editor", query: { x: "é".repeat(2049) } })).toBe(false);
        const opened = context.desktop.openPage({ extensionId: "vera.notes", pageId: "editor", query: { id: "crow" } });
        const id = posts.at(-1)?.data.id;
        expect(posts.at(-1)?.data).toMatchObject({ kind: "open", extensionId: "vera.notes", pageId: "editor", query: { id: "crow" } });
        send("open-result", { token: "token", id, opened: true }, "https://example.test");
        send("open-result", { token: "token", id, opened: true });
        expect(await opened).toBe(true);
        const pending = context.desktop.openPage({ extensionId: "vera.notes", pageId: "editor" });
        send("disconnect", { token: "token" });
        expect(await pending).toBe(false);
        context.dispose();
    });

    test("page opening waits for the first trusted hello and snapshots its target", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        const query = { note: "crow" };
        const opened = context.desktop.openPage({ extensionId: "vera.notes", pageId: "editor", query });
        query.note = "changed";
        expect(posts.map((post) => post.data.kind)).toEqual(["available"]);
        send("hello", { token: "fake" }, "https://example.test");
        expect(posts.map((post) => post.data.kind)).toEqual(["available"]);
        send("hello", { token: "token" });
        expect(posts.map((post) => post.data.kind)).toEqual(["available", "ready", "open"]);
        const request = posts.at(-1)?.data;
        expect(request).toMatchObject({ kind: "open", token: "token", query: { note: "crow" } });
        send("open-result", { token: "token", id: request?.id, opened: true });
        expect(await opened).toBe(true);
        context.dispose();
    });

    test("page openings waiting for hello are bounded and cancelled on dispose", async () => {
        const { posts, target } = frame();
        const context = setupDesktopPageContext(target);
        const requests = Array.from({ length: 8 }, () => context.desktop.openPage({ extensionId: "vera.notes", pageId: "editor" }));
        expect(await context.desktop.openPage({ extensionId: "vera.notes", pageId: "editor" })).toBe(false);
        expect(posts.map((post) => post.data.kind)).toEqual(["available"]);
        context.dispose();
        expect(await Promise.all(requests)).toEqual(Array(8).fill(false));
    });

    test("page opening returns false when hello or the desktop answer times out", async () => {
        const beforeHello = frame();
        const afterHello = frame();
        const waiting = setupDesktopPageContext(beforeHello.target);
        const unanswered = setupDesktopPageContext(afterHello.target);
        afterHello.send("hello", { token: "token" });
        expect(await Promise.all([
            waiting.desktop.openPage({ extensionId: "vera.notes", pageId: "editor" }),
            unanswered.desktop.openPage({ extensionId: "vera.notes", pageId: "editor" }),
        ])).toEqual([false, false]);
        waiting.dispose();
        unanswered.dispose();
    }, 15_000);

    test("@core cancels a changed provider and rejects oversized context", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        let finish: ((item: { label: string; text: string }) => void) | undefined;
        context.desktop.setContextProvider(() => new Promise((resolve) => { finish = resolve; }));
        send("hello", { token: "token" });
        send("get", { token: "token", id: "old" });
        await flush();
        context.desktop.setContextProvider(() => ({ label: "x", text: "y".repeat(CONTEXT_ITEM_SIZE_LIMIT) }));
        expect(posts.some((post) => post.data.id === "old" && typeof post.data.error === "string")).toBe(true);
        finish?.({ label: "old", text: "stale" });
        send("get", { token: "token", id: "new" });
        await flush();
        expect(posts.some((post) => post.data.id === "old" && post.data.item !== undefined)).toBe(false);
        expect(posts.some((post) => post.data.id === "new" && typeof post.data.error === "string")).toBe(true);
        context.dispose();
    });

    test("close tab requests reach the page handler only with the current token", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        send("hello", { token: "t1" });
        send("close-tab", { token: "t1", id: "c1" });
        await flush();
        expect(posts.at(-1)?.data).toEqual({ channel: "vera-pane-context-v1", kind: "close-tab-result", token: "t1", id: "c1", closed: false });
        let calls = 0;
        context.desktop.setCloseTabHandler(() => { calls++; return true; });
        send("close-tab", { token: "stale", id: "c2" });
        send("close-tab", { token: "t1", id: "c3" }, "https://evil.test");
        await flush();
        expect(calls).toBe(0);
        send("close-tab", { token: "t1", id: "c4" });
        await flush();
        expect(calls).toBe(1);
        expect(posts.at(-1)?.data).toEqual({ channel: "vera-pane-context-v1", kind: "close-tab-result", token: "t1", id: "c4", closed: true });
        context.desktop.setCloseTabHandler(() => { throw new Error("boom"); });
        send("close-tab", { token: "t1", id: "c5" });
        await flush();
        expect(posts.at(-1)?.data.closed).toBe(false);
        context.dispose();
    });

    test("@core visits post to the desktop, and a visit before it connects replaces the opening entry", () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        context.desktop.recordVisit({ note: "n1" });
        context.desktop.recordVisit({ note: "n2" });
        expect(posts.filter((post) => post.data.kind === "visit")).toEqual([]);
        send("hello", { token: "t1" });
        expect(posts.filter((post) => post.data.kind === "visit").map((post) => post.data))
            .toEqual([{ channel: "vera-pane-context-v1", kind: "visit", token: "t1", query: { note: "n2" }, replace: true }]);
        context.desktop.recordVisit({ folder: "f1" });
        context.desktop.recordVisit({});
        context.desktop.recordVisit({ note: "n3" }, { replace: true });
        context.desktop.recordVisit({ bad: 1 } as unknown as Record<string, string>);
        expect(posts.filter((post) => post.data.kind === "visit").slice(1).map((post) => [post.data.query, post.data.replace]))
            .toEqual([[{ folder: "f1" }, false], [{}, false], [{ note: "n3" }, true]]);
        context.dispose();
    });

    test("@core the newest title is sent when the desktop connects, then each change", () => {
        const { posts, send, context, retitle } = titledFrame("Vera");
        retitle("First");
        retitle("  Second  ");
        expect(posts.filter((post) => post.data.kind === "title")).toEqual([]);
        send("hello", { token: "t1" });
        const titles = () => posts.filter((post) => post.data.kind === "title").map((post) => post.data);
        expect(titles()).toEqual([{ channel: "vera-pane-context-v1", kind: "title", token: "t1", title: "Second" }]);
        retitle("Third");
        retitle("Third");
        retitle("");
        retitle("x".repeat(300));
        expect(titles().slice(1).map((data) => data.title)).toEqual(["Third", "", "x".repeat(200)]);
        context.dispose();
    });

    test("@core the title the page server set counts as no title, and a new document clears the last one", () => {
        const { posts, send, context, retitle } = titledFrame("Vera");
        send("hello", { token: "t1" });
        expect(posts.filter((post) => post.data.kind === "title").map((post) => post.data.title)).toEqual([""]);
        retitle("Plan");
        retitle("Vera");
        expect(posts.filter((post) => post.data.kind === "title").map((post) => post.data.title)).toEqual(["", "Plan", ""]);
        context.dispose();
    });

    test("@core a show from Back or Forward reaches the open handler marked as history", async () => {
        const { posts, target, send } = frame();
        const context = setupDesktopPageContext(target);
        const requests: [Record<string, string>, boolean][] = [];
        context.desktop.setOpenHandler((query, request) => { requests.push([query, request.history]); return true; });
        send("hello", { token: "t1" });
        send("show", { token: "t1", id: "s1", query: { note: "n1" } });
        send("show", { token: "t1", id: "s2", query: { folder: "f1" }, history: true });
        await flush();
        expect(requests).toEqual([[{ note: "n1" }, false], [{ folder: "f1" }, true]]);
        expect(posts.filter((post) => post.data.kind === "show-result").map((post) => post.data.shown)).toEqual([true, true]);
        context.dispose();
    });
});

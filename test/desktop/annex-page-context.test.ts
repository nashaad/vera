import { describe, expect, test } from "bun:test";

import { setupDesktopPageContext } from "../../clients/annex/desktop-page-context.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";

interface Posted {
    readonly data: Record<string, unknown>;
    readonly origin: string;
}

function frame() {
    const posts: Posted[] = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const parent = { postMessage: (data: Record<string, unknown>, origin: string) => posts.push({ data, origin }) };
    const target = {
        parent,
        addEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
        removeEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
    } as unknown as Window;
    const send = (kind: string, fields: Record<string, unknown> = {}, origin = "file://", source: unknown = parent): void => {
        const event = { source, origin, data: { channel: "vera-pane-context-v1", kind, ...fields } } as MessageEvent;
        for (const listener of listeners) listener(event);
    };
    return { posts, target, send };
}

async function flush(): Promise<void> {
    for (let index = 0; index < 8; index++) await Promise.resolve();
}

describe("annex page context", () => {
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
});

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

describe("annex page context", () => {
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

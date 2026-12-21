import { expect, test } from "bun:test";
import { setupDesktopPageContext } from "../../clients/page-server/desktop-page-context.ts";

function frame() {
    const posts: Array<Record<string, unknown>> = [];
    let listener: ((event: MessageEvent) => void) | undefined;
    let keyListener: ((event: KeyboardEvent) => void) | undefined;
    const parent = { postMessage: (message: Record<string, unknown>) => posts.push(message) };
    const target = {
        parent,
        addEventListener: (name: string, next: EventListener) => {
            if (name === "message") listener = next as (event: MessageEvent) => void;
            if (name === "keydown") keyListener = next as (event: KeyboardEvent) => void;
        },
        removeEventListener: (name: string) => {
            if (name === "message") listener = undefined;
            if (name === "keydown") keyListener = undefined;
        },
    } as unknown as Window;
    const send = (kind: string, token: string, extra: Record<string, unknown> = {}): void => listener?.({ source: parent, origin: "file://", data: { channel: "vera-pane-context-v1", kind, token, ...extra } } as unknown as MessageEvent);
    return { posts, send, key: (key: string) => keyListener?.({ key } as KeyboardEvent), context: setupDesktopPageContext(target) };
}

function drag() {
    const data = new Map<string, string>();
    const transfer = { effectAllowed: "uninitialized", setData: (mime: string, value: string) => data.set(mime, value) };
    const event = { type: "dragstart", dataTransfer: transfer } as unknown as DragEvent;
    const end = () => ({ type: "dragend", dataTransfer: { types: [...data.keys()] } }) as unknown as DragEvent;
    return { data, transfer, event, end };
}

test("drag end identifies its own native data and sequences reset on reconnect", () => {
    const { posts, send, context } = frame();
    const first = drag();
    expect(context.desktop.startItemDrag(first.event, { type: "note", id: "crow" })).toBe(false);
    send("hello", "secret");
    expect(context.desktop.startItemDrag(first.event, { type: "note", id: "crow" })).toBe(true);
    const payload = JSON.parse(first.data.get("application/x-vera-item")!);
    expect(payload).toEqual({ type: "note", id: "crow", nonce: expect.any(String) });
    expect(first.transfer.effectAllowed).toBe("move");
    expect(posts.at(-1)).toEqual({ channel: "vera-pane-context-v1", kind: "item-drag-start", token: "secret", ...payload, sequence: 1 });
    const second = drag();
    expect(context.desktop.startItemDrag(second.event, { type: "note", id: "second" })).toBe(true);
    const secondStart = posts.at(-1)!;
    expect(secondStart.sequence).toBe(2);
    const count = posts.length;
    context.desktop.endItemDrag(first.end());
    expect(posts).toHaveLength(count);
    context.desktop.endItemDrag(second.end());
    expect(posts.at(-1)).toEqual({ channel: "vera-pane-context-v1", kind: "item-drag-end", token: "secret", nonce: secondStart.nonce });
    context.desktop.endItemDrag(second.end());
    expect(posts).toHaveLength(count + 1);
    send("hello", "new");
    expect(context.desktop.startItemDrag(drag().event, { type: "note", id: "third" })).toBe(true);
    expect(posts.at(-1)!.sequence).toBe(1);
    context.dispose();
});

test("stale page show handlers do not run after reconnect", async () => {
    const { send, context } = frame();
    const seen: string[] = [];
    send("hello", "one");
    context.desktop.setOpenHandler((query) => { seen.push(query.note!); return true; });
    send("show", "one", { id: "first", query: { note: "old" } });
    send("disconnect", "one");
    send("hello", "two");
    await Promise.resolve();
    expect(seen).toEqual([]);
    context.desktop.setOpenHandler(undefined);
    send("show", "two", { id: "second", query: { note: "waiting" } });
    send("hello", "three");
    context.desktop.setOpenHandler((query) => { seen.push(query.note!); return true; });
    await Promise.resolve();
    expect(seen).toEqual([]);
    context.dispose();
});

test("Escape ends the active drag", () => {
    const { posts, send, key, context } = frame();
    send("hello", "token");
    context.desktop.startItemDrag(drag().event, { type: "note", id: "crow" });
    const nonce = posts.at(-1)!.nonce;
    key("Enter");
    expect(posts.at(-1)!.kind).toBe("item-drag-start");
    key("Escape");
    expect(posts.at(-1)).toEqual({ channel: "vera-pane-context-v1", kind: "item-drag-end", token: "token", nonce });
    context.dispose();
});

test("connection changes and disposal end only the current drag", () => {
    const { posts, send, context } = frame();
    send("hello", "one");
    context.desktop.startItemDrag(drag().event, { type: "note", id: "first" });
    const first = posts.at(-1)!.nonce;
    send("hello", "two");
    expect(posts.at(-2)).toEqual({ channel: "vera-pane-context-v1", kind: "item-drag-end", token: "one", nonce: first });
    context.desktop.startItemDrag(drag().event, { type: "note", id: "second" });
    const second = posts.at(-1)!.nonce;
    send("disconnect", "one");
    expect(posts.at(-1)!.kind).toBe("item-drag-start");
    send("disconnect", "two");
    expect(posts.at(-1)).toEqual({ channel: "vera-pane-context-v1", kind: "item-drag-end", token: "two", nonce: second });
    send("hello", "three");
    context.desktop.startItemDrag(drag().event, { type: "note", id: "third" });
    const third = posts.at(-1)!.nonce;
    context.dispose();
    expect(posts.at(-1)).toEqual({ channel: "vera-pane-context-v1", kind: "item-drag-end", token: "three", nonce: third });
});

test("rejects malformed drags and supports more than 1024 starts", () => {
    const { posts, send, context } = frame();
    send("hello", "token");
    const count = posts.length;
    for (const item of [ { type: "", id: "crow" }, { type: "x".repeat(201), id: "crow" }, { type: "note", id: "" }, { type: "note", id: "x".repeat(2049) } ]) {
        expect(context.desktop.startItemDrag(drag().event, item)).toBe(false);
    }
    expect(context.desktop.startItemDrag({ type: "dragstart", dataTransfer: null } as DragEvent, { type: "note", id: "crow" })).toBe(false);
    expect(posts).toHaveLength(count);
    for (let i = 1; i <= 1100; i++) {
        const next = drag();
        expect(context.desktop.startItemDrag(next.event, { type: "note", id: "crow" })).toBe(true);
        expect(posts.at(-1)!.sequence).toBe(i);
        context.desktop.endItemDrag(next.end());
    }
    context.dispose();
});

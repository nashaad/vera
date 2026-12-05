import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestModelWithRecovery } from "../../src/engine/recovery.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const options = {
    retainPartialOnAbort: true,
    onRetry: () => {},
    onFallback: () => {},
};

test("@core interrupted unresponsive provider output survives the real session store", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "vera-interrupted-stream-"));
    try {
        const path = join(workspace, "session.jsonl");
        const store = await SessionStore.create(path, { sessionId: "interrupted-stream", cwd: workspace });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "work" }] });
        const controller = new AbortController();
        const adapter: ModelAdapter = {
            stream() {
                const stream = new ModelEventStream();
                stream.push({ type: "start" });
                stream.push({ type: "thinking_start", contentIndex: 0 });
                stream.push({ type: "thinking_delta", contentIndex: 0, text: "considering" });
                stream.push({ type: "text_start", contentIndex: 1 });
                stream.push({ type: "text_delta", contentIndex: 1, text: "partial " });
                stream.push({ type: "text_delta", contentIndex: 1, text: "reply" });
                return stream;
            },
        };
        const seen: string[] = [];
        const result = await requestModelWithRecovery(adapter, {
            provider: "fixture", model: "fixture", messages: [], signal: controller.signal,
        }, {
            ...options,
            onEvent(event) {
                seen.push(event.type);
                if (event.type === "text_delta" && event.text === "reply") controller.abort(new Error("interrupted"));
            },
        });
        expect(result.stopReason).toBe("aborted");
        expect(result.content).toEqual([
            { type: "thinking", text: "considering" },
            { type: "text", text: "partial reply" },
        ]);
        expect(seen.at(-1)).toBe("error");
        await store.appendMessage(result);
        const reopened = await SessionStore.open(path);
        expect(reopened.messages().at(-1)).toEqual(result);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("@core a provider completion after interruption remains aborted", async () => {
    const controller = new AbortController();
    let calls = 0;
    const done: AssistantMessage = {
        role: "assistant",
        source: { provider: "fixture", api: "fixture", model: "fixture" },
        content: [
            { type: "text", text: "visible reply" },
            { type: "tool_call", id: "late", name: "not_run", input: {} },
        ],
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const adapter: ModelAdapter = {
        stream(request) {
            calls += 1;
            const stream = new ModelEventStream();
            request.signal?.addEventListener("abort", () => stream.push({ type: "done", message: done }), { once: true });
            stream.push({ type: "start" });
            stream.push({ type: "text_start", contentIndex: 0 });
            stream.push({ type: "text_delta", contentIndex: 0, text: "visible" });
            return stream;
        },
    };
    const result = await requestModelWithRecovery(adapter, { model: "fixture", messages: [], signal: controller.signal }, {
        ...options,
        onEvent(event) {
            if (event.type === "text_delta") controller.abort(new Error("interrupted"));
        },
    });
    expect(calls).toBe(1);
    expect(result.stopReason).toBe("aborted");
    expect(result.content).toEqual([{ type: "text", text: "visible" }]);
});

test("@core continuous post-interruption deltas do not delay or change the partial reply", async () => {
    const controller = new AbortController();
    let stop = false;
    const seen: string[] = [];
    const adapter: ModelAdapter = {
        stream() {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: "text_delta" as const, contentIndex: 0, text: "before" };
                    while (!stop) {
                        await Bun.sleep(1);
                        yield { type: "text_delta" as const, contentIndex: 0, text: "after" };
                    }
                },
                result: () => new Promise<AssistantMessage>(() => {}),
            };
        },
    };
    const work = requestModelWithRecovery(adapter, { model: "fixture", messages: [], signal: controller.signal }, {
        ...options,
        onEvent(event) {
            if (event.type === "text_delta") {
                seen.push(event.text);
                if (event.text === "before") controller.abort(new Error("interrupted"));
            }
        },
    });
    try {
        const result = await Promise.race([work, Bun.sleep(100).then(() => undefined)]);
        expect(result?.stopReason).toBe("aborted");
        expect(result?.content).toEqual([{ type: "text", text: "before" }]);
        expect(seen).toEqual(["before"]);
    } finally {
        stop = true;
        await work;
    }
});

test("@core interruption does not wait for a missing provider result", async () => {
    const controller = new AbortController();
    const adapter: ModelAdapter = {
        stream() {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: "text_delta" as const, contentIndex: 0, text: "partial" };
                },
                result() {
                    queueMicrotask(() => controller.abort(new Error("interrupted")));
                    return new Promise<AssistantMessage>(() => {});
                },
            };
        },
    };
    const result = await requestModelWithRecovery(adapter, { model: "fixture", messages: [], signal: controller.signal }, {
        ...options,
        onEvent: () => {},
    });
    expect(result.stopReason).toBe("aborted");
    expect(result.content).toEqual([{ type: "text", text: "partial" }]);
});

test("@core an interrupted recovery does not start a provider attempt", async () => {
    const controller = new AbortController();
    controller.abort(new Error("interrupted"));
    let calls = 0;
    const adapter: ModelAdapter = {
        stream() {
            calls += 1;
            return new ModelEventStream();
        },
    };
    const result = await requestModelWithRecovery(adapter, { model: "fixture", messages: [], signal: controller.signal }, {
        ...options,
        onEvent: () => {},
    });
    expect(calls).toBe(0);
    expect(result.stopReason).toBe("aborted");
    expect(result.content).toEqual([]);
});

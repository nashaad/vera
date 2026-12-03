import { describe, expect, test } from "bun:test";

import { forgetPrompt, forgetWithdrawnPrompt, initialPromptHistory, rememberPrompt, syncPromptHistory } from "../../clients/ui/src/composer/usePromptHistory.ts";
import { MAX_HISTORY_BLOCKS, type Block, type SessionWatch } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";

function user(key: string, text: string): Block {
    return { kind: "user", key, text };
}

function watch(history: readonly Block[] = [], live: readonly Block[] = []): SessionWatch {
    return { ...initialWatch("crow"), loaded: true, phase: "attached", history, live };
}

function texts(state: ReturnType<typeof initialPromptHistory>): string[] {
    return state.entries.map((entry) => entry.text);
}

describe("session prompt history", () => {
    test("@core includes only user text from the loaded and live conversation", () => {
        const state = initialPromptHistory(watch([
            user("one", "first"),
            { kind: "text", key: "two", text: "assistant" },
            { kind: "notice", key: "three", text: "internal", tone: "info" },
        ], [user("four", "second")]));
        expect(texts(state)).toEqual(["first", "second"]);
    });

    test("@core prepends earlier loaded pages without confusing repeated prompts for echoes", () => {
        const last = user("last", "same");
        const initial = watch([last]);
        let state = rememberPrompt(initialPromptHistory(initial), { requestId: "sent", text: "same" });
        state = syncPromptHistory(state, watch([user("old", "same"), last]));
        expect(texts(state)).toEqual(["same", "same", "same"]);
        const echo = user("live", "same");
        state = syncPromptHistory(state, watch([user("replacement", "same"), user("replacement2", "same"), user("replacement3", "same")]));
        expect(texts(state)).toEqual(["same", "same", "same"]);
        state = syncPromptHistory(state, watch(state.history, [echo]));
        expect(texts(state)).toEqual(["same", "same", "same", "same"]);
    });

    test("@core local sends, repeated text, live echoes and checkpoints each appear once", () => {
        const initial = watch([user("old", "same")]);
        let state = initialPromptHistory(initial);
        state = rememberPrompt(state, { requestId: "one", text: "same" });
        state = rememberPrompt(state, { requestId: "two", text: "same" });
        expect(texts(state)).toEqual(["same", "same", "same"]);
        const first = user("live1", "same");
        state = syncPromptHistory(state, watch(initial.history, [first]));
        expect(texts(state)).toEqual(["same", "same", "same"]);
        state = syncPromptHistory(state, watch(initial.history, [first, user("live2", "same")]));
        expect(texts(state)).toEqual(["same", "same", "same"]);
        state = syncPromptHistory(state, watch([user("h1", "same"), user("h2", "same"), user("h3", "same")]));
        expect(texts(state)).toEqual(["same", "same", "same"]);
        state = syncPromptHistory(state, watch([...state.history, user("h4", "received")]));
        expect(texts(state)).toEqual(["same", "same", "same", "received"]);
    });

    test("@core an initial send is reconciled when the first page arrives", () => {
        let state = initialPromptHistory(initialWatch("crow"));
        state = rememberPrompt(state, { requestId: "one", text: "first" });
        state = syncPromptHistory(state, watch([user("first", "first")]));
        expect(texts(state)).toEqual(["first"]);
    });

    test("@core a checkpoint can acknowledge a local send without a visible live echo", () => {
        let state = initialPromptHistory(watch([user("old", "first")]));
        state = rememberPrompt(state, { requestId: "one", text: "second" });
        state = syncPromptHistory(state, watch([user("new1", "first"), user("new2", "second")]));
        expect(texts(state)).toEqual(["first", "second"]);
        state = forgetPrompt(state, "one");
        expect(texts(state)).toEqual(["first", "second"]);
    });

    test("@core a checkpoint can add a repeated prompt received elsewhere", () => {
        let state = initialPromptHistory(watch([user("old", "same")]));
        state = syncPromptHistory(state, watch([user("new1", "same"), user("new2", "same")]));
        expect(texts(state)).toEqual(["same", "same"]);
    });

    test("@core refusals and withdrawals forget only the matching local send", () => {
        let state = initialPromptHistory(watch([user("old", "same")]));
        state = rememberPrompt(state, { requestId: "one", text: "same" });
        state = rememberPrompt(state, { requestId: "two", text: "same" });
        state = forgetWithdrawnPrompt(state, "same");
        expect(state.entries.map((entry) => entry.requestId)).toEqual([undefined, "one"]);
        state = forgetPrompt(state, "one");
        expect(texts(state)).toEqual(["same"]);
    });

    test("@core a same-text started prompt remains after a held prompt is withdrawn", () => {
        const initial = watch([user("older", "earlier")]);
        let state = rememberPrompt(initialPromptHistory(initial), { requestId: "held", text: "same" });
        state = syncPromptHistory(state, watch(initial.history, [user("started", "same")]));
        expect(state.entries.at(-1)).toMatchObject({ requestId: "held", text: "same", pending: false });
        state = forgetWithdrawnPrompt(state, "same");
        expect(texts(state)).toEqual(["earlier", "same"]);
        state = syncPromptHistory(state, watch([user("checkpoint-older", "earlier"), user("checkpoint-started", "same")]));
        expect(texts(state)).toEqual(["earlier", "same"]);
    });

    test("@core switching agents clears local history and all history remains bounded", () => {
        const many = Array.from({ length: MAX_HISTORY_BLOCKS + 5 }, (_, index) => user(`${index}`, `${index}`));
        let state = initialPromptHistory(watch(many));
        expect(state.entries).toHaveLength(MAX_HISTORY_BLOCKS);
        state = rememberPrompt(state, { requestId: "one", text: "latest" });
        expect(state.entries).toHaveLength(MAX_HISTORY_BLOCKS);
        state = syncPromptHistory(state, { ...watch([user("other", "other session")]), agentId: "other" });
        expect(texts(state)).toEqual(["other session"]);
    });
});

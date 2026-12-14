import { expect, test } from "bun:test";

import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import {
    parseAgentUpdate,
    parseAgentUpdateFrame,
    parseHistoryPagePayload,
} from "../../src/host/agent-update-wire.ts";

test("an update type this client does not know parses as unknown", () => {
    expect(parseAgentUpdateFrame({ type: "future_update", payload: {}, seq: 9 }))
        .toEqual({ kind: "unknown", seq: 9 });
    expect(parseAgentUpdateFrame({ type: "future_update", payload: {} }))
        .toEqual({ kind: "unknown", seq: undefined });
    expect(parseAgentUpdateFrame({ type: "future_update", seq: "9" }))
        .toEqual({ kind: "unknown", seq: undefined });
    expect(parseAgentUpdateFrame({ type: "constructor", seq: 1 }).kind).toBe("unknown");
    expect(parseAgentUpdate({ type: "future_update", seq: 9 })).toBeUndefined();
});

test("a known update type with an invalid shape stays invalid", () => {
    expect(parseAgentUpdateFrame({ type: "assistant_delta", seq: 2 }))
        .toEqual({ kind: "invalid" });
    expect(parseAgentUpdateFrame({ type: "assistant_delta", text: "one", seq: 2 }).kind)
        .toBe("update");
});

test("@core malformed notices are skippable only with a valid sequence", () => {
    const notice = {
        type: "notice",
        key: "extensions_config",
        count: 1,
        facts: { enabled: true },
    };
    expect(parseAgentUpdateFrame({ ...notice, seq: 8 }))
        .toEqual({ kind: "invalid_notice", seq: 8 });
    expect(parseAgentUpdate({ ...notice, seq: 8 })).toBeUndefined();
    expect(parseAgentUpdateFrame({ ...notice, source: "vera.example", seq: 8 }).kind)
        .toBe("update");
    for (const seq of [undefined, null, "8", -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        expect(parseAgentUpdateFrame({ ...notice, seq })).toEqual({ kind: "invalid" });
    }
    expect(parseAgentUpdateFrame({ type: "status", state: "unknown", seq: 8 }))
        .toEqual({ kind: "invalid" });
});

test("a value without an object shape or a string type is invalid", () => {
    for (const value of [null, "history", 3, [], {}, { type: 7, seq: 1 }]) {
        expect(parseAgentUpdateFrame(value)).toEqual({ kind: "invalid" });
    }
});

test("history and pages skip unknown entries but reject malformed known entries", () => {
    const reasoning = { kind: "reasoning", id: "one#r0", text: "plot the course" } as const;
    const user = { kind: "user", text: "find the island" } as const;
    const unknown = { kind: "future_entry", payload: 42 };
    const history = { type: "history" as const, seq: 1, entries: [user, unknown, reasoning] };
    expect(parseAgentUpdate(history)).toEqual({ ...history, entries: [user, reasoning] });
    expect(parseAgentUpdate({ ...history, entries: [user, { kind: "reasoning" }] })).toBeUndefined();
    expect(parseAgentUpdate({ ...history, entries: [user, { kind: "assistant", text: 42 }] })).toBeUndefined();
    expect(parseAgentUpdate({ ...history, entries: [user, { text: "missing kind" }] })).toBeUndefined();

    const page = {
        type: "history_page",
        request_id: "page-1",
        before: "two#0",
        entries: [unknown, reasoning, user],
        page: { pageVersion: 1, hasMore: false },
    };
    expect(parseHistoryPagePayload(page)).toEqual({
        before: page.before,
        entries: [reasoning, user],
        page: page.page,
    });
    expect(parseHistoryPagePayload({ ...page, entries: [{ kind: "reasoning", text: 1 }] }))
        .toBeUndefined();
});

test("host wire carries a thread brief on a user prompt and a user history entry", () => {
    const brief = { descriptionPath: "/home/crow/description.md" };
    const prompt = { type: "user_prompt" as const, content: "Do the work.", brief, seq: 3 };
    expect(parseAgentUpdate(prompt)).toEqual(prompt);
    expect(parseAgentUpdate({ ...prompt, brief: { descriptionPath: "" } })).toBeUndefined();
    expect(parseAgentUpdate({ ...prompt, brief: "path" })).toBeUndefined();
    const history = { type: "history" as const, seq: 1, entries: [{ kind: "user" as const, text: "Do the work.", brief }] };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({ ...history, entries: [{ kind: "user", text: "Do the work.", brief: {} }] }))
        .toBeUndefined();
});

test("host wire carries streamed reasoning and rejects a missing text field", () => {
    const thinking = {
        type: "assistant_thinking" as const,
        text: "the stop check runs before the flush",
        seq: 4,
    };
    expect(parseAgentUpdate(thinking)).toEqual(thinking);
    expect(parseAgentUpdate({ type: "assistant_thinking", seq: 4 })).toBeUndefined();
});

test("host wire carries reasoning progress and rejects a bad count or sequence", () => {
    const progress = {
        type: "assistant_thinking_progress" as const,
        characters: 128,
        seq: 9,
    };
    expect(parseAgentUpdate(progress)).toEqual(progress);
    expect(parseAgentUpdate({ ...progress, characters: 0 })).toEqual({ ...progress, characters: 0 });
    expect(parseAgentUpdate({ type: "assistant_thinking_progress", seq: 9 })).toBeUndefined();
    expect(parseAgentUpdate({ ...progress, characters: -1 })).toBeUndefined();
    expect(parseAgentUpdate({ ...progress, characters: 1.5 })).toBeUndefined();
    expect(parseAgentUpdate({ ...progress, characters: "12" })).toBeUndefined();
    expect(parseAgentUpdate({ ...progress, seq: -1 })).toBeUndefined();
    expect(parseAgentUpdateFrame(progress)).toEqual({ kind: "update", update: progress });
});

test("host wire validates skill catalogs and invocation outcomes", () => {
    const catalog = {
        type: "skill_catalog" as const,
        requestId: "skills-1",
        skills: [{
            name: "deploy",
            description: "Deploy the current service.",
            disableModelInvocation: true,
        }],
        warnings: [],
        seq: 1,
    };
    expect(parseAgentUpdate(catalog)).toEqual(catalog);
    expect(parseAgentUpdate({
        ...catalog,
        skills: [{ ...catalog.skills[0], disableModelInvocation: "yes" }],
    })).toBeUndefined();

    expect(parseAgentUpdate({
        type: "skill_invocation_accepted",
        requestId: "invoke-1",
        name: "deploy",
        prompt: "/deploy staging",
        queued: false,
        seq: 2,
    })).toBeDefined();
    expect(parseAgentUpdate({
        type: "skill_invocation_rejected",
        requestId: "invoke-2",
        name: "deploy",
        reason: "unavailable",
        seq: 3,
    })).toBeDefined();
});

test("host wire validates requester-owned image attachment results", () => {
    const attached = {
        type: "image_attached" as const,
        requestId: "request-1",
        attachment: {
            id: "hash.png",
            name: "screen.png",
            mediaType: "image/png",
            bytes: 3,
            width: 2,
            height: 1,
        },
    };
    expect(parseAgentUpdate(attached)).toEqual(attached);
    expect(parseAgentUpdate({ ...attached, seq: 1 })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "image_attachment_rejected",
        requestId: "request-2",
        error: "unsupported image",
    })).toEqual({
        type: "image_attachment_rejected",
        requestId: "request-2",
        error: "unsupported image",
    });
});

test("host wire validates requester-owned session name results", () => {
    expect(parseAgentUpdate({
        type: "session_name",
        requestId: "name-1",
        name: "Planning",
    })).toEqual({
        type: "session_name",
        requestId: "name-1",
        name: "Planning",
    });
    expect(parseAgentUpdate({
        type: "session_name",
        requestId: "name-1",
        name: null,
        seq: 1,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "session_name_rejected",
        requestId: "name-2",
        reason: "invalid",
    })).toBeDefined();
});

test("host wire validates withdrawn prompts", () => {
    const withdrawn = {
        type: "prompt_withdrawn" as const,
        requestId: "r1",
        content: "compare",
        attachmentIds: ["image-1"],
        seq: 3,
    };
    expect(parseAgentUpdate(withdrawn)).toEqual(withdrawn);
    expect(parseAgentUpdate({ ...withdrawn, requestId: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...withdrawn, content: 4 })).toBeUndefined();
    expect(parseAgentUpdate({ ...withdrawn, attachmentIds: [""] })).toBeUndefined();
    expect(parseAgentUpdate({ ...withdrawn, attachmentIds: "image-1" })).toBeUndefined();
    const forwarded = { content: "the tide turns at noon", from: "project_chat" as const };
    const withForwarded = { ...withdrawn, forwarded };
    expect(parseAgentUpdate(withForwarded)).toEqual(withForwarded);
    const withSource = { ...withForwarded, sourceAgentId: "coordinator-1" };
    expect(parseAgentUpdate(withSource)).toEqual(withSource);
    expect(parseAgentUpdate({ ...withForwarded, sourceAgentId: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...withdrawn, forwarded: { content: "words" } })).toBeUndefined();
    expect(parseAgentUpdate({
        ...withdrawn,
        forwarded: { content: 4, from: "project_chat" },
    })).toBeUndefined();
    const withImages = { ...withdrawn, forwarded: { ...forwarded, attachmentIds: ["image-2"] } };
    expect(parseAgentUpdate(withImages)).toEqual(withImages);
    expect(parseAgentUpdate({
        ...withdrawn,
        forwarded: { ...forwarded, attachmentIds: [""] },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...withdrawn,
        forwarded: { ...forwarded, attachmentIds: "image-2" },
    })).toBeUndefined();
});

test("@core withdrawal notices carry a valid request ID across the wire", () => {
    for (const key of ["queue_withdraw_empty", "queue_withdraw_failed"]) {
        const notice = { type: "notice", key, count: 1, requestId: "request-1", seq: 2 } as const;
        const encoded: unknown[] = [];
        const encode = createProtocolEncoder({ send: (update) => { encoded.push(update); } });
        encode({ type: "notice", key, count: 1, requestId: "request-1" });
        expect(parseAgentUpdate(encoded[0])).toEqual({ ...notice, seq: 1 });
        expect(parseAgentUpdate(notice)).toEqual(notice);
        expect(parseAgentUpdate({ ...notice, requestId: "" })).toBeUndefined();
        expect(parseAgentUpdate({ ...notice, requestId: 7 })).toBeUndefined();
        const { requestId: _requestId, ...older } = notice;
        expect(parseAgentUpdate(older)).toEqual(older);
    }
});

test("turn finished accepts an optional model error", () => {
    const update = {
        type: "turn_finished" as const,
        outcome: "error" as const,
        error: "unsupported reasoning effort",
        seq: 1,
    };

    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({ ...update, error: 42 })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, error: "   " })).toBeUndefined();
});

test("stop causes survive live and paged updates, with unknown values ignored", () => {
    const finished = { type: "turn_finished", outcome: "aborted", seq: 1 } as const;
    expect(parseAgentUpdate(finished)).toEqual(finished);
    expect(parseAgentUpdate({ ...finished, stopCause: "host_stopped" }))
        .toEqual({ ...finished, stopCause: "host_stopped" });
    expect(parseAgentUpdate({ ...finished, stopCause: "future_cause" })).toEqual(finished);

    const error = { kind: "error", outcome: "aborted", stopCause: "host_stopped" } as const;
    const crash = {
        kind: "harness", text: "repaired", tone: "soft", stopCause: "host_stopped_unexpectedly",
    } as const;
    const unknown = { kind: "error", outcome: "aborted", stopCause: "future_cause" } as const;
    const history = { type: "history", entries: [error, crash, unknown], seq: 2 } as const;
    const expected = [error, crash, { kind: "error", outcome: "aborted" } as const];
    expect(parseAgentUpdate(history)).toEqual({ ...history, entries: expected });
    const page = {
        type: "history_page", request_id: "page", before: "next", entries: history.entries,
        page: { pageVersion: 1, hasMore: false },
    } as const;
    expect(parseHistoryPagePayload(page)).toEqual({ before: "next", entries: expected, page: page.page });
});

test("turn finished and history accept only a true steered flag", () => {
    const finished = {
        type: "turn_finished" as const,
        outcome: "aborted" as const,
        steered: true as const,
        seq: 1,
    };
    expect(parseAgentUpdate(finished)).toEqual(finished);
    expect(parseAgentUpdate({ ...finished, steered: false })).toBeUndefined();

    const history = {
        type: "history" as const,
        entries: [{
            kind: "error" as const,
            outcome: "aborted" as const,
            steered: true as const,
        }],
        seq: 2,
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        entries: [{ kind: "error", outcome: "aborted", steered: "yes" }],
    })).toBeUndefined();
});

test("history accepts a page only when every field is complete", () => {
    const page = {
        pageVersion: 1,
        hasMore: true,
        olderBefore: "message-1#0",
        headId: "message-9#0",
        tailId: "message-8#0",
    };
    const history = {
        type: "history" as const,
        entries: [],
        seq: 2,
        page,
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        page: { ...page, hasMore: "yes" },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...history,
        page: { ...page, pageVersion: 0 },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...history,
        page: { ...page, olderBefore: "" },
    })).toBeUndefined();
});

test("turn finished and history carry the classifier failure that ended a turn", () => {
    const classifierFailure = {
        tool: "write",
        classifier: "openai-codex/gpt-6-luna",
        kind: "rate_limit" as const,
        detail: "OpenAI Codex usage limit reached",
        resetsAt: 1792103726000,
    };
    const finished = {
        type: "turn_finished" as const,
        outcome: "error" as const,
        error: "The approval classifier failed.",
        classifierFailure,
        seq: 1,
    };
    const history = {
        type: "history" as const,
        entries: [{
            kind: "error" as const,
            outcome: "error" as const,
            detail: "The approval classifier failed.",
            classifierFailure,
        }],
        seq: 1,
    };

    expect(parseAgentUpdate(finished)).toEqual(finished);
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...finished,
        classifierFailure: { tool: "write", kind: "no_route" },
    })).toBeDefined();
    expect(parseAgentUpdate({
        ...finished,
        classifierFailure: { ...classifierFailure, kind: "asleep" },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...finished,
        classifierFailure: { ...classifierFailure, tool: "" },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...finished,
        classifierFailure: { ...classifierFailure, resetsAt: "6:35 PM" },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...history,
        entries: [{ ...history.entries[0], classifierFailure: { tool: "write" } }],
    })).toBeUndefined();
});

test("turn finished and history carry the model failure that ended a turn", () => {
    const modelFailure = {
        model: "faux/crow-main",
        kind: "rate_limit" as const,
        statusCode: 429,
        providerMessage: "The crow is out of rum.",
        resetsAt: 1792103726000,
    };
    const finished = {
        type: "turn_finished" as const,
        outcome: "error" as const,
        error: "faux returned HTTP 429",
        modelFailure,
        seq: 1,
    };
    const history = {
        type: "history" as const,
        entries: [{
            kind: "error" as const,
            outcome: "error" as const,
            detail: "faux returned HTTP 429",
            modelFailure,
        }],
        seq: 1,
    };

    expect(parseAgentUpdate(finished)).toEqual(finished);
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({ ...finished, modelFailure: { model: "faux/crow-main", kind: "server" } }))
        .toBeDefined();
    for (const bad of [
        { ...modelFailure, model: "" },
        { ...modelFailure, kind: "asleep" },
        { ...modelFailure, statusCode: 42 },
        { ...modelFailure, resetsAt: "6:35 PM" },
        { ...modelFailure, providerMessage: 7 },
    ]) {
        expect(parseAgentUpdate({ ...finished, modelFailure: bad })).toBeUndefined();
        expect(parseAgentUpdate({
            ...history,
            entries: [{ ...history.entries[0], modelFailure: bad }],
        })).toBeUndefined();
    }
});

test("request build failures decode in live updates, history, and pages", () => {
    const failure = { model: "stub/crow", kind: "request_build" as const };
    const entry = { kind: "error" as const, outcome: "error" as const, detail: "duplicate ID", modelFailure: failure };
    const finished = { type: "turn_finished" as const, outcome: "error" as const, error: "duplicate ID", modelFailure: failure, seq: 1 };
    const history = { type: "history" as const, entries: [entry, { kind: "future_entry" }], seq: 2 };
    const page = { type: "history_page", request_id: "page-1", before: "x", entries: [entry, { kind: "future_entry" }], page: { pageVersion: 1 as const, hasMore: false } };

    expect(parseAgentUpdateFrame(finished)).toEqual({ kind: "update", update: finished });
    expect(parseAgentUpdate(history)).toEqual({ ...history, entries: [entry] });
    expect(parseHistoryPagePayload(page)).toEqual({ before: "x", entries: [entry], page: page.page });
    expect(parseAgentUpdateFrame({ ...finished, modelFailure: { ...failure, model: 4 } }))
        .toEqual({ kind: "invalid" });
    expect(parseAgentUpdate({ ...history, entries: [{ ...entry, modelFailure: { ...failure, statusCode: "400" } }] }))
        .toBeUndefined();
    expect(parseAgentUpdateFrame({ type: "future_update", seq: 3 })).toEqual({ kind: "unknown", seq: 3 });
});

test("a classifier review carries the call's args when the host sends them", () => {
    const review = {
        type: "tool_review" as const,
        tool: "bash",
        args: { command: "rm -rf ~/crows-nest" },
        decision: "deny" as const,
        reason: "Burns the nest.",
        riskLevel: "high" as const,
        userAuthorization: "low" as const,
        seq: 1,
    };
    const { args: _args, ...older } = review;

    expect(parseAgentUpdate(review)).toEqual(review);
    expect(parseAgentUpdate(older)).toEqual(older);
    expect(parseAgentUpdate({ ...review, effectiveAuthorization: "approved_once" }))
        .toMatchObject({ effectiveAuthorization: "approved_once" });
    expect(parseAgentUpdate({ ...review, effectiveAuthorization: "standing" })).toBeUndefined();
    expect(parseAgentUpdate({ ...review, args: "rm -rf ~/crows-nest" })).toBeUndefined();
});

test("history accepts only a complete classifier outcome on a tool result", () => {
    const history = {
        type: "history" as const,
        entries: [
            {
                kind: "tool_result" as const,
                tool: "bash",
                output: "Sinks the ship.",
                isError: true,
                withheld: true as const,
                classifierOutcome: {
                    kind: "denied" as const,
                    riskLevel: "critical" as const,
                    reason: "Sinks the ship.",
                },
            },
            {
                kind: "tool_result" as const,
                tool: "write",
                output: "The turn was cancelled before classification finished.",
                isError: true,
                classifierOutcome: { kind: "cancelled" as const },
            },
        ],
        seq: 1,
    };
    const denied = history.entries[0]!;

    expect(parseAgentUpdate(history)).toEqual(history);
    for (const classifierOutcome of [
        { ...denied.classifierOutcome, riskLevel: "dire" },
        { ...denied.classifierOutcome, reason: "  " },
        { kind: "denied", riskLevel: "high" },
        { kind: "skipped" },
        "denied",
    ]) {
        expect(parseAgentUpdate({
            ...history,
            entries: [{ ...denied, classifierOutcome }],
        })).toBeUndefined();
    }
    expect(parseAgentUpdate({
        ...history,
        entries: [{ ...denied, withheld: false }],
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...history,
        entries: [{ ...denied, classifierOutcome: { kind: "failed" } }],
    })).toBeDefined();
});

test("host wire accepts only complete tool presentations", () => {
    const update = {
        type: "tool_presentation" as const,
        tool: "edit",
        presentation: {
            kind: "unified_diff" as const,
            path: "notes.txt",
            patch: "--- notes.txt\n+++ notes.txt\n",
        },
        seq: 1,
    };
    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({
        ...update,
        presentation: { ...update.presentation, patch: "" },
    })).toBeUndefined();
});

test("host wire accepts checklists and scratch diffs and rejects malformed ones", () => {
    const checklist = {
        type: "tool_presentation" as const,
        tool: "write",
        presentation: {
            kind: "checklist" as const,
            path: "/tmp/vera/s/todo.md",
            title: "Raid",
            items: [{ text: "Chart the reef", done: true, justDone: true as const }],
        },
        seq: 1,
    };
    expect(parseAgentUpdate(checklist)).toEqual(checklist);
    expect(parseAgentUpdate({
        ...checklist,
        presentation: { ...checklist.presentation, items: [] },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...checklist,
        presentation: {
            ...checklist.presentation,
            items: [{ text: "Chart the reef", done: "yes" }],
        },
    })).toBeUndefined();

    const scratch = {
        type: "tool_presentation" as const,
        tool: "write",
        presentation: {
            kind: "unified_diff" as const,
            path: "/tmp/vera/s/notes.md",
            patch: "--- a\n+++ b\n",
            scratch: true as const,
        },
        seq: 2,
    };
    expect(parseAgentUpdate(scratch)).toEqual(scratch);
    expect(parseAgentUpdate({
        ...scratch,
        presentation: { ...scratch.presentation, scratch: false },
    })).toBeUndefined();
});

test("@core host wire carries a tool notice's page link, live and in history, and refuses a malformed one", () => {
    const presentation = {
        kind: "tool_notice" as const,
        text: "Artifact page",
        action: "open_browser" as const,
        link: { title: "Raid", page: "/x/vera.artifacts/artifacts", query: { session: "s1", artifact: "raid" } },
    };
    const live = { type: "tool_presentation" as const, tool: "artifact_write", presentation, seq: 1 };
    expect(parseAgentUpdate(live)).toEqual(live);
    const history = { type: "history" as const, entries: [{ kind: "presentation" as const, presentation }], seq: 1 };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({ ...live, presentation: { ...presentation, action: "page.openBrowser" } })).toBeUndefined();
    for (const link of [
        { ...presentation.link, title: "" },
        { ...presentation.link, page: "not a path!" },
        { ...presentation.link, query: { session: 1 } },
        { ...presentation.link, query: { "a b": "1" } },
        "page",
    ]) {
        expect(parseAgentUpdate({ ...live, presentation: { ...presentation, link } })).toBeUndefined();
    }
});

test("host wire carries managed process identity on Bash completion", () => {
    const update = {
        type: "tool_finished" as const,
        tool: "bash",
        output: "Process still running",
        isError: false,
        processId: "p-1234abcd",
        seq: 3,
    };
    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({ ...update, processId: "" })).toBeUndefined();

    const history = {
        type: "history" as const,
        entries: [{
            kind: "tool_result" as const,
            tool: "bash",
            output: "Process still running",
            isError: false,
            processId: "p-1234abcd",
        }],
        seq: 3,
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        entries: [{ ...history.entries[0], processId: "" }],
    })).toBeUndefined();
});

test("host wire validates context measurements", () => {
    expect(parseAgentUpdate({
        type: "context",
        measurement: { tokens: 64_500, capacity: 258_000, estimated: true },
        seq: 1,
    })).toBeDefined();
    // A window is optional, but a nonsensical one is not passed through as if
    // it were absent: it would render a percentage of nothing.
    expect(parseAgentUpdate({
        type: "context",
        measurement: { tokens: 64_500, capacity: 0, estimated: true },
        seq: 1,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "context",
        measurement: { tokens: -1, estimated: true },
        seq: 1,
    })).toBeUndefined();
    // The label is what separates a counted number from a guessed one, so an
    // unlabelled measurement is refused rather than assumed exact.
    expect(parseAgentUpdate({
        type: "context",
        measurement: { tokens: 64_500 },
        seq: 1,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "history",
        entries: [],
        context: { tokens: -1, estimated: false },
        seq: 1,
    })).toBeUndefined();
});

test("host wire validates subagent model diagnostics", () => {
    const update = {
        type: "model_settings" as const,
        requestId: "settings-1",
        pending: false,
        settings: {
            model: "parent-model",
            subagentDefault: {
                mode: "fixed" as const,
                model: "child-model",
                reasoningEffort: "low",
            },
        },
        seq: 1,
    };

    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({
        ...update,
        settings: {
            ...update.settings,
            subagentDefault: { mode: "fixed" },
        },
    })).toBeUndefined();
});

test("host wire validates model activity", () => {
    const retry = {
        type: "model_activity" as const,
        phase: "retrying" as const,
        model: "openai/gpt-5.6-sol",
        nextAttempt: 2,
        maxAttempts: 3,
        delayMs: 500,
        retryAt: "2026-07-29T17:00:00.000Z",
        replacesPartialAttempt: true as const,
        failure: {
            kind: "server" as const,
            statusCode: 503,
        },
        seq: 4,
    };

    expect(parseAgentUpdate(retry)).toEqual(retry);
    expect(parseAgentUpdate({ ...retry, nextAttempt: 4 })).toBeUndefined();
    expect(parseAgentUpdate({ ...retry, replacesPartialAttempt: false }))
        .toBeUndefined();
    expect(parseAgentUpdate({
        ...retry,
        failure: { ...retry.failure, kind: "made_up" },
    })).toBeUndefined();
});

test("host wire validates terminal resident failures", () => {
    const update = {
        type: "agent_failed" as const,
        failureId: "failure-1",
        detail: "Resident agent stopped unexpectedly",
        seq: 2,
    };
    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({ ...update, failureId: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, detail: "   " })).toBeUndefined();
});

test("history accepts durable model errors", () => {
    const update = {
        type: "history" as const,
        entries: [{ kind: "error" as const, detail: "rate limited" }],
        seq: 1,
    };

    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({
        ...update,
        entries: [{ kind: "error", detail: "" }],
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...update,
        entries: [{ kind: "error", detail: "   " }],
    })).toBeUndefined();
});

test("host wire validates task notifications", () => {
    expect(parseAgentUpdate({
        type: "task_notification",
        deliveryId: "completion:child-1",
        sourceAgentId: "child-1",
        content: "The tests pass.",
        seq: 7,
    })).toEqual({
        type: "task_notification",
        deliveryId: "completion:child-1",
        sourceAgentId: "child-1",
        content: "The tests pass.",
        seq: 7,
    });
    expect(parseAgentUpdate({
        type: "task_notification",
        deliveryId: "",
        sourceAgentId: "child-1",
        content: "The tests pass.",
        seq: 7,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "task_notification",
        deliveryId: "attention:child-1:message-1",
        sourceAgentId: "child-1",
        content: "Which file?",
        kind: "attention",
        seq: 8,
    })).toMatchObject({ kind: "attention" });
    expect(parseAgentUpdate({
        type: "task_notification",
        deliveryId: "attention:child-1:message-1",
        sourceAgentId: "child-1",
        content: "Which file?",
        kind: "other",
        seq: 8,
    })).toBeUndefined();
});

test("host wire carries an extension's delivery live and in history", () => {
    const notice = {
        type: "task_notification",
        deliveryId: "inbox:1",
        sourceAgentId: "example.scout",
        content: "Gulls off the port bow.",
        kind: "attention",
        sourceKind: "extension",
        seq: 3,
    } as const;
    expect(parseAgentUpdate(notice)).toEqual(notice);
    expect(parseAgentUpdate({ ...notice, sourceKind: "parrot" })).toBeUndefined();

    const entry = {
        id: "m1#0",
        kind: "delivery",
        deliveryId: "inbox:1",
        sourceAgentId: "example.scout",
        deliveryKind: "attention",
        content: "Gulls off the port bow.",
        sourceKind: "extension",
    } as const;
    expect(parseAgentUpdate({ type: "history", entries: [entry], seq: 4 }))
        .toEqual({ type: "history", entries: [entry], seq: 4 });
    expect(parseAgentUpdate({ type: "history", entries: [{ ...entry, deliveryKind: undefined }], seq: 4 }))
        .toBeUndefined();
});

test("@core host wire carries a project thread report live and in history", () => {
    const notice = {
        type: "task_notification",
        deliveryId: "project-thread:thread-1:1",
        sourceAgentId: "thread-1",
        content: 'Thread "Crow fix" finished its turn.',
        kind: "completion",
        sourceKind: "project_thread",
        seq: 4,
    } as const;
    expect(parseAgentUpdate(notice)).toEqual(notice);
    expect(parseAgentUpdate({ ...notice, sourceKind: "parrot" })).toBeUndefined();

    const entry = {
        id: "m1#0",
        kind: "delivery",
        deliveryId: "project-thread:thread-1:1",
        sourceAgentId: "thread-1",
        deliveryKind: "completion",
        content: 'Thread "Crow fix" finished its turn.',
        sourceKind: "project_thread",
    } as const;
    expect(parseAgentUpdate({ type: "history", entries: [entry], seq: 5 }))
        .toEqual({ type: "history", entries: [entry], seq: 5 });
});

test("host wire validates bounded-data notices", () => {
    const notice = {
        type: "notice" as const,
        key: "inbox",
        count: 4,
        seq: 7,
    };

    expect(parseAgentUpdate(notice)).toEqual(notice);
    expect(parseAgentUpdate({ ...notice, key: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...notice, count: -1 })).toBeUndefined();
    expect(parseAgentUpdate({ ...notice, count: 1.5 })).toBeUndefined();
    expect(parseAgentUpdate({ ...notice, count: "4" })).toBeUndefined();
});

test("@core host wire carries a notice's source and facts only together", () => {
    const notice = {
        type: "notice" as const,
        key: "probe",
        count: 1,
        source: "vera.example",
        facts: { calls: 3, warm: false, model: "faux/test" },
        seq: 8,
    };

    expect(parseAgentUpdate(notice)).toEqual(notice);
    expect(parseAgentUpdate({ ...notice, source: undefined, facts: undefined })).toEqual({
        type: "notice", key: "probe", count: 1, seq: 8,
    });
    expect(parseAgentUpdate({ ...notice, source: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...notice, source: "x".repeat(129) })).toBeUndefined();
    expect(parseAgentUpdate({ ...notice, source: undefined })).toBeUndefined();
    expect(parseAgentUpdate({ ...notice, facts: { nested: { calls: 1 } } })).toBeUndefined();
    expect(parseAgentUpdate({ ...notice, facts: { calls: Number.NaN } })).toBeUndefined();
});

test("host wire validates model settings results", () => {
    const availableModels = [{
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "GLM-5.2",
        description: "fast fallback model",
        refreshable: true,
        levels: [{ id: "high", label: "High", description: "slow and careful" }],
        defaultLevel: "high",
    }];
    const pooled = [{
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        label: "gpt-5.6-sol",
        available: false,
        verified: false,
        levels: [],
    }];
    expect(parseAgentUpdate({
        type: "model_settings",
        requestId: "settings-1",
        settings: {
            model: "next-model",
            reasoningEffort: "high",
            availableModels,
            refreshableProviders: ["openrouter", "empty-gateway"],
            pooled,
        },
        pending: true,
        seq: 8,
    })).toEqual({
        type: "model_settings",
        requestId: "settings-1",
        settings: {
            model: "next-model",
            reasoningEffort: "high",
            availableModels,
            refreshableProviders: ["openrouter", "empty-gateway"],
            pooled,
        },
        pending: true,
        seq: 8,
    });
    expect(parseAgentUpdate({
        type: "model_settings",
        requestId: "settings-2",
        settings: { model: "next-model", reasoningEffort: "" },
        pending: false,
        seq: 9,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "model_settings",
        requestId: "settings-2",
        settings: { model: "next-model" },
        pending: false,
        updatedDefaults: false,
        seq: 9,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "model_settings",
        requestId: "settings-2",
        settings: {
            model: "next-model",
            availableModels: [{
                provider: "openrouter",
                model: "z-ai/glm-5.2",
                label: "GLM-5.2",
                description: "fast fallback model",
            }],
        },
        pending: false,
        seq: 9,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "model_settings",
        requestId: "settings-2",
        settings: {
            model: "next-model",
            pooled: [{
                provider: "openai-codex",
                model: "gpt-5.6-sol",
                label: "gpt-5.6-sol",
                available: false,
                levels: [],
            }],
        },
        pending: false,
        seq: 9,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "model_settings_rejected",
        requestId: "settings-3",
        reason: "invalid",
        seq: 10,
    })).toEqual({
        type: "model_settings_rejected",
        requestId: "settings-3",
        reason: "invalid",
        seq: 10,
    });
});

test("host wire validates pool admission updates", () => {
    expect(parseAgentUpdate({
        type: "pool_admission_progress",
        requestId: "pool-1",
        step: "level:high",
        label: "Reasoning High",
        status: "running",
        seq: 4,
    })).toEqual({
        type: "pool_admission_progress",
        requestId: "pool-1",
        step: "level:high",
        label: "Reasoning High",
        status: "running",
        seq: 4,
    });
    expect(parseAgentUpdate({
        type: "pool_admission_progress",
        requestId: "pool-1",
        step: "tool_call",
        label: "Calls a tool",
        status: "failed",
        detail: "did not call the probe tool",
        seq: 5,
    })).toMatchObject({ detail: "did not call the probe tool" });
    expect(parseAgentUpdate({
        type: "pool_admission_progress",
        requestId: "pool-1",
        step: "tool_call",
        label: "Calls a tool",
        status: "exploded",
        seq: 6,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "pool_admission_result",
        requestId: "pool-1",
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        verdict: "incompatible",
        reason: "did not call the probe tool",
        statusCode: 400,
        seq: 7,
    })).toEqual({
        type: "pool_admission_result",
        requestId: "pool-1",
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        verdict: "incompatible",
        reason: "did not call the probe tool",
        statusCode: 400,
        seq: 7,
    });
    expect(parseAgentUpdate({
        type: "pool_admission_result",
        requestId: "pool-1",
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        verdict: "maybe",
        seq: 8,
    })).toBeUndefined();
});

test("host wire validates permission results", () => {
    expect(parseAgentUpdate({
        type: "permissions",
        requestId: "permissions-1",
        mode: "full_access",
        pending: false,
        seq: 11,
    })).toEqual({
        type: "permissions",
        requestId: "permissions-1",
        mode: "full_access",
        pending: false,
        seq: 11,
    });
    expect(parseAgentUpdate({
        type: "permissions",
        requestId: "permissions-sync",
        mode: "readonly",
        pending: false,
        warning: "The permission change took effect, but synchronizing it failed.",
        seq: 14,
    })).toEqual({
        type: "permissions",
        requestId: "permissions-sync",
        mode: "readonly",
        pending: false,
        warning: "The permission change took effect, but synchronizing it failed.",
        seq: 14,
    });
    expect(parseAgentUpdate({
        type: "permissions",
        requestId: "permissions-empty-warning",
        mode: "readonly",
        pending: false,
        warning: "",
        seq: 15,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "permissions",
        requestId: "permissions-2",
        mode: "../always-allow",
        pending: false,
        seq: 12,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "permissions",
        requestId: "permissions-2",
        mode: "auto",
        pending: false,
        inspection: {
            selected: {
                name: "auto",
                rules: [],
                defaultOutcome: "review",
            },
            availableModes: ["auto"],
            activeGrants: [{ id: "", kind: "action", when: {} }],
        },
        seq: 12,
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "permissions_rejected",
        requestId: "permissions-3",
        reason: "unavailable",
        seq: 13,
    })).toEqual({
        type: "permissions_rejected",
        requestId: "permissions-3",
        reason: "unavailable",
        seq: 13,
    });
});

test("host wire migrates legacy permission inspections from a resident host", () => {
    const update = parseAgentUpdate({
        type: "permissions",
        requestId: "permissions-legacy",
        mode: "auto",
        pending: false,
        inspection: {
            selected: {
                name: "auto",
                rules: [{
                    name: "routine.read",
                    when: { capability: "read", confidence: "exact" },
                    then: "allow",
                }],
                defaultOutcome: "review",
                reviewerProfile: "default",
            },
            availableProfiles: ["auto"],
            activeGrants: [{
                id: "grant-1",
                kind: "capability",
                when: { capability: "write", confidence: "exact" },
                scope: "session",
                lifetime: "session",
            }],
        },
        seq: 1,
    });
    expect(update).toMatchObject({
        type: "permissions",
        inspection: {
            selected: {
                rules: [{ when: { verb: "read" } }],
            },
            activeGrants: [{ kind: "action", when: { verb: "write" } }],
        },
    });
});

test("host wire validates semantic session grants on approvals", () => {
    const approval = {
        type: "ui_request",
        requestId: "approval-1",
        request: {
            type: "tool_approval",
            toolCall: {
                id: "call-1",
                name: "bash",
                input: { command: "git push origin main" },
            },
            reason: "This command may access the network.",
            warning: "",
            permissionGrants: [{
                kind: "action",
                when: { operation: "git.push" },
                scope: "session",
                lifetime: "session",
            }],
        },
        seq: 1,
    } as const;

    expect(parseAgentUpdate(approval)).toEqual(approval);
    expect(parseAgentUpdate({
        ...approval,
        request: {
            ...approval.request,
            permissionGrants: [],
        },
    })).toBeUndefined();
});

test("host wire accepts approvals with or without folder facts", () => {
    const approval = {
        type: "ui_request",
        requestId: "approval-1",
        request: {
            type: "tool_approval",
            toolCall: { id: "call-1", name: "bash", input: { command: "ls" } },
            reason: "This command may read files.",
            warning: "",
        },
        seq: 1,
    } as const;

    expect(parseAgentUpdate(approval)).toEqual(approval);
    const withFacts = {
        ...approval,
        request: { ...approval.request, workspace: "/work/project", chat: true },
    };
    expect(parseAgentUpdate(withFacts)).toEqual(withFacts);
    const project = {
        ...approval,
        request: { ...approval.request, workspace: "/work/project", chat: false },
    };
    expect(parseAgentUpdate(project)).toEqual(project);
    const reviewed = {
        ...approval,
        request: {
            ...approval.request,
            review: { decision: "deny", reason: "Risky", riskLevel: "high", model: "r/m" },
            allowNotes: false,
            restrictedChoices: true,
        },
    } as const;
    expect(parseAgentUpdate(reviewed)).toEqual(reviewed);

    for (const bad of [
        { allowNotes: true },
        { review: { decision: "allow", reason: "Risky", riskLevel: "high" } },
        { review: { decision: "deny", reason: "", riskLevel: "high" } },

        { workspace: "" },
        { workspace: 7 },
        { chat: "yes" },
    ]) {
        expect(parseAgentUpdate({
            ...approval,
            request: { ...approval.request, ...bad },
        })).toBeUndefined();
    }
});

test("host wire validates semantic configuration destinations", () => {
    const request = {
        type: "ui_request",
        requestId: "configuration-1",
        request: {
            type: "configuration_required",
            destination: {
                kind: "model_assignment",
                assignment: "subagents",
            },
            reason: "Two launches need configuration.",
            pendingAction: {
                id: "batch-1",
                kind: "subagent_launch",
                count: 2,
            },
        },
        seq: 1,
    } as const;
    expect(parseAgentUpdate(request)).toEqual(request);
    expect(parseAgentUpdate({
        ...request,
        request: {
            ...request.request,
            destination: {
                kind: "model_assignment",
                assignment: "subagents",
                row: 3,
            },
        },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        ...request,
        request: {
            ...request.request,
            pendingAction: { ...request.request.pendingAction, count: 0 },
        },
    })).toBeUndefined();
});

test("host wire validates targeted timeline replies", () => {
    const boundary = {
        userMessageId: "message-1",
        timestamp: "2026-07-19T12:00:00.000Z",
        prompt: "first request",
        position: 0,
    };
    expect(parseAgentUpdate({
        type: "timeline",
        requestId: "list-1",
        boundaries: [boundary],
    })).toEqual({
        type: "timeline",
        requestId: "list-1",
        boundaries: [boundary],
    });
    expect(parseAgentUpdate({
        type: "timeline_action_preview",
        requestId: "preview-1",
        plan: {
            planId: "plan-1",
            expectedHeadId: "message-2",
            boundary,
            keptMessageCount: 0,
            setAsideMessageCount: 2,
        },
    })?.type).toBe("timeline_action_preview");
    expect(parseAgentUpdate({
        type: "timeline_action_applied",
        requestId: "apply-1",
        planId: "plan-1",
    })?.type).toBe("timeline_action_applied");
    expect(parseAgentUpdate({
        type: "timeline_action_rejected",
        requestId: "apply-2",
        operation: "apply",
        reason: "session_changed",
    })?.type).toBe("timeline_action_rejected");

    expect(parseAgentUpdate({
        type: "timeline",
        requestId: "list-1",
        boundaries: [boundary],
        seq: 14,
    })).toBeUndefined();

    expect(parseAgentUpdate({
        type: "timeline",
        requestId: "list-1",
        boundaries: [{ ...boundary, position: -1 }],
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "timeline_action_preview",
        requestId: "preview-1",
        plan: {
            planId: "plan-1",
            expectedHeadId: "",
            boundary,
            keptMessageCount: 0,
            setAsideMessageCount: 2,
        },
    })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "timeline_action_rejected",
        requestId: "apply-2",
        operation: "apply",
        reason: "overwrite_files",
    })).toBeUndefined();
});

test("host wire validates reviewer decisions", () => {
    const update = {
        type: "tool_review" as const,
        tool: "bash",
        decision: "allow" as const,
        riskLevel: "low" as const,
        userAuthorization: "unknown" as const,
        reason: "Read-only listing of a sibling project.",
        seq: 3,
    };

    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({ ...update, decision: "deny" }))
        .toEqual({ ...update, decision: "deny" });
    expect(parseAgentUpdate({ ...update, decision: "maybe" })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, reason: 42 })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, tool: undefined })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, riskLevel: "spicy" })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, userAuthorization: undefined }))
        .toBeUndefined();
});

test("host wire carries a model substitution and rejects an unknown scope", () => {
    const substitution = {
        type: "model_substitution" as const,
        model: "openai/gpt-5",
        requested: "high",
        using: "medium",
        reason: "unsupported value for reasoning_effort",
        scope: "effort" as const,
        source: "turn" as const,
        seq: 3,
    };
    expect(parseAgentUpdate(substitution)).toEqual(substitution);
    expect(parseAgentUpdate({ ...substitution, scope: "guess" }))
        .toBeUndefined();
    expect(parseAgentUpdate({ ...substitution, reason: 7 })).toBeUndefined();
    // The source is what tells a parent-turn fallback from a spawn's own, and
    // the status line reads only the former. An update without it is refused
    // rather than guessed at.
    const { source: _dropped, ...sourceless } = substitution;
    expect(parseAgentUpdate(sourceless)).toBeUndefined();
    expect(parseAgentUpdate({ ...substitution, source: "elsewhere" }))
        .toBeUndefined();
});

test("host wire replays a substitution entry inside a history update", () => {
    const history = {
        type: "history" as const,
        seq: 1,
        entries: [{
            kind: "model_substitution" as const,
            substitution: {
                model: "openai/gpt-5",
                requested: "openai/gpt-5",
                using: "openai/gpt-4",
                reason: "server error",
                scope: "model" as const,
            },
        }],
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        entries: [{ kind: "model_substitution", substitution: { model: "a" } }],
    })).toBeUndefined();
});

test("host wire carries oneshot replies to the client that asked", () => {
    const result = {
        type: "oneshot_result" as const,
        requestId: "oneshot-1",
        text: "a second opinion",
        model: "gpt-5.5",
    };

    expect(parseAgentUpdate(result)).toEqual(result);
    expect(parseAgentUpdate({ ...result, provider: "openrouter" })).toBeDefined();
    // A oneshot is not a turn, so it carries no sequence.
    expect(parseAgentUpdate({ ...result, seq: 1 })).toBeUndefined();
    expect(parseAgentUpdate({ ...result, model: undefined })).toBeUndefined();
    expect(parseAgentUpdate({ ...result, requestId: "" })).toBeUndefined();
    expect(parseAgentUpdate({
        type: "oneshot_rejected",
        requestId: "oneshot-2",
        reason: "unknown model",
    })).toBeDefined();
    expect(parseAgentUpdate({
        type: "oneshot_rejected",
        requestId: "oneshot-2",
    })).toBeUndefined();
});

test("a history entry carrying an ID survives a client that predates it", () => {
    // The decoder is the compatibility boundary: an older client must neither
    // reject the entry nor drop the field it does not know about.
    const update = {
        type: "history",
        entries: [
            { id: "message-1#0", kind: "user", text: "first request" },
            { id: "message-1#1", kind: "assistant", text: "first answer" },
        ],
        seq: 0,
    } as const;

    expect(parseAgentUpdate(update)).toEqual(update);
});

test("a breaker trip decodes, and a malformed one does not", () => {
    const update = {
        type: "tool_breaker_tripped",
        tool: "bash",
        denials: 3,
        action: "withheld",
        seq: 7,
    } as const;

    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({ ...update, action: "shrugged" })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, denials: 0 })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, tool: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, seq: undefined })).toBeUndefined();
});

test("a history entry without an ID still decodes", () => {
    const update = {
        type: "history",
        entries: [{ kind: "user", text: "first request" }],
        seq: 0,
    } as const;

    expect(parseAgentUpdate(update)).toEqual(update);
});

test("fixed question policy survives the wire and rejects invalid policy values", () => {
    const update = { type: "ui_request", requestId: "fixed", seq: 1,
        request: { type: "user_question", question: "Continue?", allowCustom: false,
            choices: [{ id: "no", label: "No" }, { id: "yes", label: "Yes" }] } } as const;
    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({ ...update, request: { ...update.request, allowCustom: "false" } })).toBeUndefined();
});


test("custom question labels survive decoding and reject invalid values", () => {
    const update = { type: "ui_request", requestId: "question", seq: 1,
        request: { type: "user_question", question: "Continue?", customLabel: "Enter amount", allowNotes: false,
            choices: [{ id: "stop", label: "Stop" }, { id: "ignore", label: "Ignore" }] } } as const;
    expect(parseAgentUpdate(update)).toEqual(update);
    expect(parseAgentUpdate({ ...update, request: { ...update.request, customLabel: 3 } })).toBeUndefined();
    expect(parseAgentUpdate({ ...update, request: { ...update.request, allowNotes: "false" } })).toBeUndefined();
});

test("history accepts transcript notices and rejects malformed ones", () => {
    for (const tone of ["primary", "soft", "error"] as const) {
        const update = { type: "history" as const, seq: 1, entries: [{ kind: "harness" as const, text: "context", tone }] };
        expect(parseAgentUpdate(update)).toEqual(update);
    }
    for (const entry of [{ kind: "harness", text: 3, tone: "soft" }, { kind: "harness", text: "context", tone: "invalid" }]) {
        expect(parseAgentUpdate({ type: "history", seq: 1, entries: [entry] })).toBeUndefined();
    }
});

test("host wire carries when a transcript entry was recorded and rejects a non-number", () => {
    const history = {
        type: "history" as const,
        entries: [{ id: "m1#0", kind: "user" as const, text: "hoist the crow flag", recordedAt: 1_791_480_000_000 }],
        seq: 1,
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        entries: [{ ...history.entries[0], recordedAt: "09:12" }],
    })).toBeUndefined();
});

test("host wire carries hook context facts live and in history", () => {
    const live = { type: "hook_context" as const, phase: "pre_turn" as const, source: "lookout", seq: 4 };
    expect(parseAgentUpdate(live)).toEqual(live);
    const { source: _source, ...sourceless } = live;
    expect(parseAgentUpdate(sourceless)).toEqual(sourceless);
    expect(parseAgentUpdate({ ...live, phase: "guess" })).toBeUndefined();
    expect(parseAgentUpdate({ ...live, source: "" })).toBeUndefined();

    const history = {
        type: "history" as const,
        seq: 5,
        entries: [{ kind: "hook_context" as const, phase: "pre_turn" as const, source: "lookout" }],
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        entries: [{ kind: "hook_context", phase: "pre_turn", source: 7 }],
    })).toBeUndefined();
});

test("host wire carries a turn_ending continuation live and in history", () => {
    const live = { type: "hook_context" as const, phase: "turn_ending" as const, source: "lookout", seq: 6 };
    expect(parseAgentUpdate(live)).toEqual(live);
    const history = {
        type: "history" as const,
        seq: 7,
        entries: [{ kind: "hook_context" as const, phase: "turn_ending" as const, source: "lookout" }],
    };
    expect(parseAgentUpdate(history)).toEqual(history);
});

test("host wire carries a hook's display line and rejects one that is not a short single line", () => {
    const live = {
        type: "hook_context" as const,
        phase: "pre_turn" as const,
        source: "lookout",
        display: "Spotted: treasure under the third palm",
        seq: 8,
    };
    expect(parseAgentUpdate(live)).toEqual(live);
    expect(parseAgentUpdate({ ...live, display: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...live, display: "two\nlines" })).toBeUndefined();
    expect(parseAgentUpdate({ ...live, display: "x".repeat(201) })).toBeUndefined();

    const history = {
        type: "history" as const,
        seq: 9,
        entries: [{
            kind: "hook_context" as const,
            phase: "turn_ending" as const,
            source: "lookout",
            display: "Back to digging: no map drawn",
        }],
    };
    expect(parseAgentUpdate(history)).toEqual(history);
    expect(parseAgentUpdate({
        ...history,
        entries: [{ kind: "hook_context", phase: "turn_ending", display: 7 }],
    })).toBeUndefined();
});

test("host wire carries what a compaction started from and rejects a bad trigger", () => {
    const started = {
        type: "compaction",
        phase: "started",
        strategy: "full-summary",
        trigger: "manual",
        tokens: 182_000,
        capacity: 200_000,
        seq: 4,
    } as const;
    expect(parseAgentUpdate(started)).toEqual(started);
    expect(parseAgentUpdate({ ...started, trigger: "storm" })).toBeUndefined();
    expect(parseAgentUpdate({ ...started, tokens: -1 })).toBeUndefined();
    expect(parseAgentUpdate({ ...started, capacity: "big" })).toBeUndefined();
});

test("history page payloads carry validated entries and page information", () => {
    const payload = {
        type: "history_page",
        request_id: "history-page-1",
        before: "message-260#0",
        entries: [{
            kind: "assistant",
            id: "message-259#0",
            text: "older",
        }],
        page: {
            pageVersion: 1,
            hasMore: true,
            olderBefore: "message-20#0",
            headId: "message-499",
            tailId: "message-259#0",
        },
    } as const;
    expect(parseHistoryPagePayload(payload)).toEqual({
        before: "message-260#0",
        entries: payload.entries,
        page: payload.page,
    });
    expect(parseHistoryPagePayload({ ...payload, extra: true }))
        .toMatchObject({ before: "message-260#0" });
    expect(parseHistoryPagePayload({
        ...payload,
        page: { pageVersion: 0 },
    })).toBeUndefined();
    expect(parseHistoryPagePayload({
        ...payload,
        entries: [{ kind: "assistant" }],
    })).toBeUndefined();
    expect(parseHistoryPagePayload({ ...payload, before: "" })).toBeUndefined();
    expect(parseHistoryPagePayload({
        ...payload,
        type: "history_page_failed",
    })).toBeUndefined();
});

test("tool_started accepts an optional non-empty toolCallId and rejects a malformed one", () => {
    expect(parseAgentUpdate({ type: "tool_started", tool: "read", args: {}, seq: 1, toolCallId: "call_1" }))
        .toMatchObject({ toolCallId: "call_1" });
    expect(parseAgentUpdate({ type: "tool_started", tool: "read", args: {}, seq: 1 })).toBeDefined();
    expect(parseAgentUpdate({ type: "tool_started", tool: "read", args: {}, seq: 1, toolCallId: "" })).toBeUndefined();
    expect(parseAgentUpdate({ type: "tool_started", tool: "read", args: {}, seq: 1, toolCallId: 7 })).toBeUndefined();
});

test("tool_finished validates toolCallId, truncation and agentName", () => {
    const base = { type: "tool_finished", tool: "subagent", output: "ok", isError: false, seq: 2 };
    const full = {
        ...base,
        toolCallId: "call_2",
        truncation: { originalBytes: 90_000, retainedBytes: 4_096, spillPath: "/tmp/spill.txt" },
        agentName: "reviewer",
    };
    expect(parseAgentUpdate(full)).toMatchObject({ toolCallId: "call_2", agentName: "reviewer" });
    expect(parseAgentUpdate(base)).toBeDefined();
    expect(parseAgentUpdate({ ...base, toolCallId: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, agentName: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, truncation: { originalBytes: 90_000 } })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, truncation: { originalBytes: -1, retainedBytes: 4 } })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, truncation: { originalBytes: 9, retainedBytes: -4 } })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, truncation: { originalBytes: 9, retainedBytes: 4, spillPath: "" } })).toBeUndefined();
});

test("turn_finished validates finalText, requestId and joinedRequestIds", () => {
    const base = { type: "turn_finished" as const, seq: 3 };
    expect(parseAgentUpdate({ ...base, finalText: "Done.", requestId: "r1", joinedRequestIds: ["r2"] }))
        .toMatchObject({ finalText: "Done.", requestId: "r1", joinedRequestIds: ["r2"] });
    expect(parseAgentUpdate({ ...base, finalText: "" })).toMatchObject({ finalText: "" });
    expect(parseAgentUpdate(base)).toEqual(base);
    expect(parseAgentUpdate({ ...base, finalText: 3 })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, requestId: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, joinedRequestIds: "r2" })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, joinedRequestIds: ["r2", ""] })).toBeUndefined();
});

test("turn_finished carries any output value or an outputError, never both", () => {
    const base = { type: "turn_finished" as const, seq: 3 };
    for (const output of [{ gold: 3 }, [], "x", 0, false, null]) {
        expect(parseAgentUpdate({ ...base, output })).toEqual({ ...base, output } as never);
    }
    expect(parseAgentUpdate({ ...base, outputError: "output.gold is missing" })).toMatchObject({ outputError: "output.gold is missing" });
    expect(parseAgentUpdate({ ...base, outputError: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, outputError: 3 })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, output: null, outputError: "both" })).toBeUndefined();
});

test("task_notification accepts an optional non-empty agentName and rejects any other value", () => {
    const base = { type: "task_notification", deliveryId: "completion:c1", sourceAgentId: "c1", content: "done", kind: "completion", seq: 3 };
    expect(parseAgentUpdate({ ...base, agentName: "reviewer" })).toMatchObject({ agentName: "reviewer" });
    expect(parseAgentUpdate(base)).toBeDefined();
    expect(parseAgentUpdate({ ...base, agentName: "" })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, agentName: 7 })).toBeUndefined();
    expect(parseAgentUpdate({ ...base, agentName: null })).toBeUndefined();
});

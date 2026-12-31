import { expect, test } from "bun:test";
import {
    parseColor,
    TextAttributes,
    type StyledText,
} from "@opentui/core";

import {
    appendTuiExtensionBlock,
    applyTuiTheme,
    appendTuiDiagnostic,
    appendTuiNotice,
    appendTuiThought,
    toggleTuiThinking,
    transcriptMessageId,
    toggleTuiToolDetails,
    applyAgentUpdate,
    applyHistoryPage,
    EARLIER_HISTORY_FAILED_TEXT,
    EARLIER_HISTORY_LOADING_TEXT,
    EARLIER_HISTORY_TOO_LARGE_TEXT,
    setEarlierHistoryStatus,
    beginNextQueuedTuiTurn,
    beginTuiAdmission,
    dropTuiAdmission,
    beginTuiTurn,
    createTuiState,
    tuiPoolListing,
    dropTuiThinking,
    failTuiConnection,
    queueTuiPrompt,
    openedReasoningText,
    renderTuiEntry,
    renderTuiQueuedPrompt,
    setTuiWorkspaceRoot,
    tuiDisplayPath,
    tuiEntryMarginTop,
    tuiToolRowText,
    TUI_MUTED,
    TUI_ACCENT,
    TUI_CRITICAL,
    TUI_DANGER,
    TUI_SUCCESS,
    type TuiState,
    type TuiTextTranscriptEntry,
    type TuiTranscriptEntry,
} from "../../clients/tui/state.ts";
import { historyWindowFirstUserText } from "../../clients/shared/history-window.ts";
import type { TranscriptEntry } from "../../src/engine/protocol.ts";
import { classifierFailureText, modelFailureText } from "../../clients/tui/failure-text.ts";
import { resolveTuiDiagnostic } from "../../clients/tui/diagnostic-severity.ts";
import { VERA_TUI_THEME } from "../../clients/tui/theme.ts";
import type { AgentUpdate } from "../../src/engine/protocol.ts";
import { renderTuiStatusDetailsLine } from "../../clients/tui/status.ts";

/** One phase of reasoning, as the provider delivers it: text, then a summary. */
function thinkFor(state: TuiState, text: string, seconds: number): TuiState {
    return appendTuiThought(
        applyAgentUpdate(state, { type: "assistant_thinking", text, seq: 1 }),
        seconds,
    );
}

/** A transcript row as one line, gutter included. */
function entryLine(entry: TuiTranscriptEntry): string {
    if (entry.kind === "diff") {
        return entry.text;
    }
    return `${entry.prefix ?? ""}${tuiToolRowText(entry)}`;
}

function plainText(styled: StyledText): string {
    return styled.chunks.map((chunk) => chunk.text).join("");
}

test("what an extension injected is not drawn, and survives a rebuild", () => {
    // The model is sent the note and the message; the band is what the user
    // said, so the note is left out of it. Losing this makes an extension's
    // machinery read as the user's own words.
    const note = "<system-note>\ndugg joined\n</system-note>\n\n";
    let state = beginTuiTurn(
        createTuiState(),
        `${note}hi @all`,
        undefined,
        note.length,
    );
    expect(plainText(renderTuiEntry(state.entries[0]!))).toBe("hi @all");

    // A history rebuild carries the replaced text and knows nothing about the
    // injection, so the live entry hands the measure back.
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [{ kind: "user", text: `${note}hi @all` }],
        seq: 2,
    });
    expect(plainText(renderTuiEntry(state.entries[0]!))).toBe("hi @all");
});

test("soft harness prose stays visible when history is rebuilt", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{
            kind: "harness",
            text: "Caught up with 2 new turns.",
            tone: "soft",
        }],
        seq: 1,
    });

    expect(state.entries).toEqual([{
        kind: "notice",
        text: "Caught up with 2 new turns.",
        tone: "soft",
    }]);
    expect(plainText(renderTuiEntry(state.entries[0]!)))
        .toBe("Caught up with 2 new turns.");
    expect(renderTuiEntry(state.entries[0]!).chunks[0]?.attributes)
        .toBe(TextAttributes.ITALIC);
});

test("host stop causes render live and from error or harness history", () => {
    for (const [stopCause, text] of [
        ["host_stopped", "Host stopped"],
        ["host_stopped_unexpectedly", "Host stopped unexpectedly"],
    ] as const) {
        const live = applyAgentUpdate(beginTuiTurn(createTuiState(), "go"), {
            type: "turn_finished",
            outcome: "aborted",
            stopCause,
            seq: 1,
        });
        expect(live.entries.at(-1)).toMatchObject({ kind: "notice", diagnostic: { message: text } });

        const history = applyAgentUpdate(createTuiState(), {
            type: "history",
            entries: [{ kind: "error", outcome: "aborted", stopCause }],
            seq: 2,
        });
        expect(history.entries.at(-1)).toMatchObject({ kind: "notice", diagnostic: { message: text } });

        const failed = applyAgentUpdate(beginTuiTurn(createTuiState(), "go"), {
            type: "turn_finished",
            outcome: "error",
            error: "The session process exited.",
            stopCause,
            seq: 2,
        });
        expect(failed.entries.at(-1)).toMatchObject({ kind: "notice", diagnostic: { message: text } });
        const failedHistory = applyAgentUpdate(createTuiState(), {
            type: "history",
            entries: [{ kind: "error", outcome: "error", detail: "The session process exited.", stopCause }],
            seq: 2,
        });
        expect(failedHistory.entries.at(-1)).toMatchObject({ kind: "notice", diagnostic: { message: text } });

        const refreshed = applyAgentUpdate(live, {
            type: "history",
            entries: [{ kind: "error", outcome: "aborted", stopCause }],
            seq: 2,
        });
        expect(refreshed.entries.filter((entry) =>
            entry.kind === "notice" && entry.diagnostic?.message === text,
        )).toHaveLength(1);
    }

    const crashed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{
            kind: "harness",
            text: "Vera crashed before this turn finished",
            tone: "error",
            stopCause: "host_stopped_unexpectedly",
        }],
        seq: 3,
    });
    expect(crashed.entries.map((entry) => entry.kind === "notice" ? entry.text : "")).toEqual([
        "Host stopped unexpectedly",
    ]);

    const legacy = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "error", outcome: "aborted" },
            { kind: "error", outcome: "aborted", stopCause: "unknown" } as unknown as TranscriptEntry,
        ],
        seq: 4,
    });
    expect(legacy.entries.map((entry) => entry.kind === "notice" ? entry.diagnostic?.message : "")).toEqual([
        "Interrupted",
        "Interrupted",
    ]);
});

test("a success notice renders in the success color, upright", () => {
    const rendered = renderTuiEntry({
        kind: "notice",
        text: "✓ signed in to OpenAI Codex",
        tone: "success",
    });

    expect(plainText(rendered)).toBe("✓ signed in to OpenAI Codex");
    expect(rendered.chunks[0]?.fg).toEqual(parseColor(TUI_SUCCESS));
    expect(rendered.chunks[0]?.attributes ?? 0).toBe(0);
});

test("ask_user completion is semantic in live and replayed transcripts", () => {
    const output = JSON.stringify({
        choice_id: "preview-channel",
        label: "Preview",
        notes: "ship after lunch",
    });
    let live = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "ask_user",
        args: { question: "Which channel?" },
        seq: 1,
    });
    live = applyAgentUpdate(live, {
        type: "tool_finished",
        tool: "ask_user",
        output,
        seq: 2,
    });
    const liveResult = live.entries.find((entry) =>
        entry.kind === "tool" && entry.result === true
    );
    expect(liveResult?.text).toBe("Answered: Preview (notes: ship after lunch)");
    expect(liveResult?.text).not.toContain("choice_id");
    const liveHeader = live.entries.find((entry) =>
        entry.kind === "tool_header"
    );
    expect(plainText(renderTuiEntry(liveHeader!))).toContain(
        "\n  └ Answered: Preview (notes: ship after lunch)",
    );

    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "ask_user", args: { question: "Which channel?" } },
            { kind: "tool_result", tool: "ask_user", output, isError: false },
        ],
        seq: 3,
    });
    const replayResult = replayed.entries.find((entry) =>
        entry.kind === "tool" && entry.result === true
    );
    expect(replayResult?.text).toBe(liveResult?.text);
});

test("a completion reports the time the reasoning behind it took", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "weighing the two orderings",
        seq: 1,
    });
    state = appendTuiThought(state, 3.04);

    expect(state.entries).toEqual([{
        kind: "thought",
        text: "Reasoning summary: 3.0s",
        seconds: 3.04,
        reasoning: "weighing the two orderings",
    }]);
    expect(plainText(renderTuiEntry(state.entries[0]!)))
        .toBe("Reasoning summary: 3.0s  Ctrl+O reasoning");
});

test("history restores a reasoning row without a duration and Ctrl+O opens it", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "user", text: "find the island" },
            { kind: "reasoning", text: "follow the stars", id: "reply#r0" },
            { kind: "assistant", text: "sail north" },
        ],
        seq: 1,
    });
    expect(state.entries.map((entry) => entry.kind)).toEqual(["user", "thought", "assistant"]);
    expect(state.entries[1]).toEqual({
        kind: "thought",
        text: "Reasoning summary",
        reasoning: "follow the stars",
        entryId: "reply#r0",
    });
    expect(plainText(renderTuiEntry(state.entries[1]!)))
        .toBe("Reasoning summary  Ctrl+O reasoning");
    state = toggleTuiThinking(state);
    expect(openedReasoningText(state.entries[1]!)).toBe("follow the stars");
    expect(plainText(renderTuiEntry(state.entries[1]!)))
        .toBe("Reasoning summary  Ctrl+O hide reasoning");
});

test("a checkpoint matches its live reasoning row without duplicating it", () => {
    let state = thinkFor(createTuiState(), "follow the stars", 2.1);
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [{ kind: "reasoning", text: "follow the stars", id: "reply#r0" }],
        seq: 2,
    });
    expect(state.entries).toEqual([{
        kind: "thought",
        text: "Reasoning summary: 2.1s",
        seconds: 2.1,
        reasoning: "follow the stars",
        entryId: "reply#r0",
    }]);
});

test("restored reasoning across tool calls remains one untimed row", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "reasoning", text: "check the map" },
            { kind: "tool", tool: "read", args: {} },
            { kind: "reasoning", text: "choose a heading" },
            { kind: "tool", tool: "read", args: {} },
            { kind: "assistant", text: "sail north" },
        ],
        seq: 1,
    });
    const thoughts = state.entries.filter((entry) => entry.kind === "thought");
    expect(thoughts).toHaveLength(1);
    expect(thoughts[0]).toMatchObject({
        text: "Reasoning summary",
        reasoning: "check the map\n\nchoose a heading",
    });
    expect(thoughts[0]).not.toHaveProperty("seconds");
});

test("tool calls between two stretches of thinking do not split the row", () => {
    let state = thinkFor(createTuiState(), "reading the boundary", 2.4);
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "search",
        args: { pattern: "fold" },
        seq: 1,
    });
    state = thinkFor(state, "checking the suffix", 2.9);

    const thoughts = state.entries.filter((entry) => entry.kind === "thought");
    expect(thoughts).toHaveLength(1);
    expect(thoughts[0]?.text).toBe("Reasoning summary: 5.3s");
});

test("an empty phase that took no time reports nothing", () => {
    expect(appendTuiThought(createTuiState(), 0).entries).toEqual([]);
});

test("consecutive thought phases report as one stretch", () => {
    let state = thinkFor(createTuiState(), "first", 2.5);
    state = thinkFor(state, "second", 2.0);
    state = thinkFor(state, "third", 1.5);

    expect(state.entries).toEqual([{
        kind: "thought",
        text: "Reasoning summary: 6.0s",
        seconds: 6,
        reasoning: "first\n\nsecond\n\nthird",
    }]);
});

test("summaries a shortened rebuild strands report as one stretch", () => {
    let state = beginTuiTurn(createTuiState(), "go");
    for (const [index, seconds] of [11, 6.8, 9.2].entries()) {
        state = thinkFor(state, `phase ${index}`, seconds);
        state = applyAgentUpdate(state, {
            type: "tool_started",
            tool: "search",
            args: { pattern: String(index) },
            seq: 1,
        });
        state = applyAgentUpdate(state, {
            type: "assistant_delta",
            text: `answer ${index}`,
            seq: 2,
        });
    }
    state = applyAgentUpdate(state, {
        type: "turn_finished",
        outcome: "aborted",
        seq: 3,
    });

    // A checkpoint replays fewer rows than the live transcript held, so every
    // summary anchored past its end lands at the tail, behind the notice.
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "go" },
            { kind: "error", outcome: "aborted" },
        ],
        seq: 4,
    });

    // The whole stretch reads as one row, above the notice that ended it.
    const thoughts = state.entries.filter((entry) => entry.kind === "thought");
    expect(thoughts).toHaveLength(1);
    expect(thoughts[0]?.text).toBe("Reasoning summary: 27.0s");
    const thought = thoughts[0];
    if (thought === undefined || thought.kind === "diff") {
        throw new Error("Expected one thought row");
    }
    expect(thought.reasoning).toBe("phase 0\n\nphase 1\n\nphase 2");
    expect(state.entries.at(-1)?.kind).toBe("notice");
});

test("streamed reasoning shows live and is rebuilt from what arrived", () => {
    let state = createTuiState();
    for (const text of ["first ", "part"]) {
        state = applyAgentUpdate(state, {
            type: "assistant_thinking",
            text,
            seq: 1,
        });
    }

    // Deltas are fragments, so they join exactly as they arrived, and the live
    // row carries the whole of it rather than the last delta.
    expect(state.entries).toEqual([{ kind: "thinking", text: "first part" }]);
    expect(state.pendingThinking).toBe("first part");
});

test("a run of live reasoning deltas rewrites one row in place", () => {
    let state = createTuiState();
    for (const text of ["weighing ", "the ", "two"]) {
        state = applyAgentUpdate(state, {
            type: "assistant_thinking",
            text,
            seq: 1,
        });
    }

    expect(state.entries).toEqual([{ kind: "thinking", text: "weighing the two" }]);

    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "Answer",
        seq: 2,
    });
    for (const text of [" order", "ings"]) {
        state = applyAgentUpdate(state, {
            type: "assistant_thinking",
            text,
            seq: 3,
        });
    }

    expect(state.entries).toEqual([
        { kind: "thinking", text: "weighing the two orderings" },
        { kind: "assistant", text: "Answer" },
    ]);
    expect(state.pendingThinking).toBe("weighing the two orderings");
});

test("live reasoning after a tool call moves to the end of the transcript", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "reading ",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "search",
        args: { pattern: "fold" },
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_thinking",
        text: "the suffix",
        seq: 3,
    });

    expect(state.entries.map((entry) => entry.kind)).toEqual([
        "tool_header",
        "tool",
        "thinking",
    ]);
    expect(state.entries.at(-1)?.text).toBe("reading the suffix");
});

test("a live reasoning row behind an answer moves in front of it", () => {
    const state = applyAgentUpdate({
        ...createTuiState(),
        entries: [
            { kind: "assistant", text: "Answer" },
            { kind: "thinking", text: "first " },
        ],
        pendingThinking: "first ",
    }, {
        type: "assistant_thinking",
        text: "part",
        seq: 1,
    });

    expect(state.entries).toEqual([
        { kind: "thinking", text: "first part" },
        { kind: "assistant", text: "Answer" },
    ]);
    expect(state.pendingThinking).toBe("first part");
});

test("a history rebuild keeps the last request recipe when occupancy arrives without one", () => {
    const projection = {
        estimatedTokens: 100,
        components: [{
            kind: "prompt_contribution" as const,
            id: "core.project-instructions",
            owner: "core",
            source: "contextual",
            displayName: "Project instructions",
            count: 1,
            estimatedTokens: 100,
        }],
    };
    let state = applyAgentUpdate(createTuiState(), {
        type: "context",
        measurement: { tokens: 100, estimated: true, projection },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [],
        context: { tokens: 120, estimated: true },
        seq: 1,
    });
    expect(state.context?.tokens).toBe(120);
    expect(state.context?.projection).toEqual(projection);
});

test("a rewind history with its own recipe replaces the dropped turn", () => {
    const dropped = {
        estimatedTokens: 32_761,
        components: [{
            kind: "message" as const,
            id: "message:7",
            owner: "session",
            source: "tool_result",
            displayName: "read In flight.md",
            count: 1,
            estimatedTokens: 32_761,
        }],
    };
    const kept = {
        estimatedTokens: 16_099,
        components: [{
            kind: "message" as const,
            id: "message:1",
            owner: "session",
            source: "user",
            displayName: "user message",
            count: 1,
            estimatedTokens: 16_099,
        }],
    };
    let state = applyAgentUpdate(createTuiState(), {
        type: "context",
        measurement: { tokens: 32_761, estimated: true, projection: dropped },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [],
        context: { tokens: 16_099, estimated: true, projection: kept },
        seq: 1,
    });
    expect(state.context?.tokens).toBe(16_099);
    expect(state.context?.projection).toEqual(kept);
});

test("the thought summary folds the reasoning it collected", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "weighing the two orderings",
        seq: 1,
    });
    state = appendTuiThought(state, 12.4);

    expect(state.entries).toEqual([{
        kind: "thought",
        text: "Reasoning summary: 12.4s",
        seconds: 12.4,
        reasoning: "weighing the two orderings",
    }]);
    expect(state.pendingThinking).toBeUndefined();
    expect(plainText(renderTuiEntry(state.entries[0]!)))
        .toBe("Reasoning summary: 12.4s  Ctrl+O reasoning");
});

test("toggling reasoning opens every fold and every later one", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "weighing the two orderings",
        seq: 1,
    });
    state = toggleTuiThinking(appendTuiThought(state, 12.4));

    expect(state.entries[0]).toEqual({
        kind: "thought",
        text: "Reasoning summary: 12.4s",
        seconds: 12.4,
        reasoning: "weighing the two orderings",
        expanded: true,
    });
    expect(plainText(renderTuiEntry(state.entries[0]!)))
        .toBe("Reasoning summary: 12.4s  Ctrl+O hide reasoning");
    expect(openedReasoningText(state.entries[0]!)).toBe("weighing the two orderings");

    // The flag holds, so a later summary arrives already open.
    state = applyAgentUpdate(state, {
        type: "assistant_thinking",
        text: "second burst",
        seq: 2,
    });
    state = appendTuiThought(state, 1.5);
    expect(state.entries[1]).toBeUndefined();
    expect(state.entries[0]).toMatchObject({
        text: "Reasoning summary: 13.9s",
        seconds: 13.9,
        reasoning: "weighing the two orderings\n\nsecond burst",
        expanded: true,
    });

    expect(toggleTuiThinking(state).entries[0]).toMatchObject({
        text: "Reasoning summary: 13.9s",
        seconds: 13.9,
        expanded: false,
    });
});

test("expanded reasoning does not show Markdown heading markers", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "**Estimating remaining work**\n---\n\n## Checking shipped slices ##",
        seq: 1,
    });
    state = toggleTuiThinking(appendTuiThought(state, 3.3));

    expect(openedReasoningText(state.entries[0]!))
        .toBe("Estimating remaining work\n\nChecking shipped slices");
});

test("expanded reasoning stacks bare titles and keeps a gap before body text", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "**Plotting the course**\n\n**Counting the doubloons**"
            + "\n\n**Raising the black flag**\n\nThe crow wants the flag up before dawn.",
        seq: 1,
    });
    state = toggleTuiThinking(appendTuiThought(state, 2.1));

    expect(openedReasoningText(state.entries[0]!)).toBe(
        "Plotting the course\nCounting the doubloons\nRaising the black flag"
        + "\n\nThe crow wants the flag up before dawn.",
    );
});

test("opened reasoning shows a repeated title once", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "**Checking the map**\n\n**Checking the map**\n\n**Digging the chest**"
            + "\n\n**Checking the map**",
        seq: 1,
    });
    state = toggleTuiThinking(appendTuiThought(state, 4.2));

    expect(openedReasoningText(state.entries[0]!))
        .toBe("Checking the map\nDigging the chest\nChecking the map");
});

test("only an opened thought has text under its header", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "**Plotting the course**",
        seq: 1,
    });
    state = appendTuiThought(state, 1.1);

    expect(openedReasoningText(state.entries[0]!)).toBe("");
    expect(openedReasoningText({ kind: "assistant", text: "hello" })).toBe("");
});

test("dropping live reasoning leaves settled rows alone", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_delta",
        text: "here is the fix",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_thinking",
        text: "second reasoning burst",
        seq: 2,
    });

    const dropped = dropTuiThinking(state);
    expect(dropped.entries).toEqual([{
        kind: "assistant",
        text: "here is the fix",
    }]);
    expect(dropped.pendingThinking).toBeUndefined();
});

test("turn completion moves checkpointed thoughts before the final answer", () => {
    const state = applyAgentUpdate({
        ...createTuiState(),
        working: true,
        entries: [
            { kind: "user", text: "how much work is left?" },
            { kind: "assistant", text: "Five release slices remain." },
            {
                kind: "thought",
                text: "Reasoning summary: 6.6s",
                seconds: 6.6,
                reasoning: "Estimating the remaining work",
            },
        ],
    }, { type: "turn_finished", seq: 1 });

    expect(state.entries.map((entry) => entry.kind)).toEqual([
        "user",
        "thought",
        "assistant",
    ]);
    expect(state.entries[1]).toMatchObject({
        reasoning: "Estimating the remaining work",
    });
});

test("idle status also keeps a late reasoning row before the final answer", () => {
    const state = applyAgentUpdate({
        ...createTuiState(),
        working: true,
        entries: [
            { kind: "user", text: "how much work is left?" },
            { kind: "assistant", text: "Five release slices remain." },
            {
                kind: "thought",
                text: "Reasoning summary: 4.6s",
                seconds: 4.6,
                reasoning: "Summarizing active unfinished tasks",
            },
        ],
    }, { type: "status", state: "idle", seq: 1 });

    expect(state.working).toBe(false);
    expect(state.entries.map((entry) => entry.kind)).toEqual([
        "user",
        "thought",
        "assistant",
    ]);
});

test("a thought summary survives a history rebuild in place", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "weighing the two orderings",
        seq: 1,
    });
    state = appendTuiThought(state, 8.3);
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "move the flush above the check",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "which ordering?" },
            { kind: "assistant", text: "move the flush above the check" },
        ],
        seq: 3,
    });

    // The summary has no backing message, so the rebuild has to re-place it.
    expect(state.entries).toEqual([
        {
            kind: "thought",
            text: "Reasoning summary: 8.3s",
            seconds: 8.3,
            reasoning: "weighing the two orderings",
        },
        { kind: "user", text: "which ordering?" },
        { kind: "assistant", text: "move the flush above the check" },
    ]);
});

test("client notices do not push later reasoning summaries to the tail", () => {
    let state = createTuiState();
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "first" },
            { kind: "assistant", text: "first answer" },
        ],
        seq: 1,
    });
    state = {
        ...state,
        entries: [
            { kind: "user", text: "first" },
            { kind: "thought", text: "Reasoning summary: 1.0s" },
            { kind: "assistant", text: "first answer" },
        ],
    };
    state = appendTuiNotice(state, "Switched models.", "soft");
    state = {
        ...state,
        entries: [
            ...state.entries,
            { kind: "user", text: "second" },
            { kind: "thought", text: "Reasoning summary: 2.0s" },
            { kind: "assistant", text: "second answer" },
        ],
    };

    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "first" },
            { kind: "assistant", text: "first answer" },
            { kind: "user", text: "second" },
            { kind: "assistant", text: "second answer" },
        ],
        seq: 2,
    });

    expect(state.entries.map((entry) => entry.text)).toEqual([
        "first",
        "Reasoning summary: 1.0s",
        "first answer",
        "Switched models.",
        "second",
        "Reasoning summary: 2.0s",
        "second answer",
    ]);
});

test("reasoning collected mid-turn survives a history rebuild", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "weighing the two orderings",
        seq: 1,
    });
    // A turn emits history while it is still streaming. The rebuild drops the
    // live row, and it is put back from the reasoning that already arrived.
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [{ kind: "user", text: "which ordering?" }],
        seq: 2,
    });

    expect(state.entries).toEqual([
        { kind: "user", text: "which ordering?" },
        { kind: "thinking", text: "weighing the two orderings" },
    ]);
    expect(state.pendingThinking).toBe("weighing the two orderings");
});

test("TUI state tracks a streamed turn and tool activity", () => {
    let state = beginTuiTurn(createTuiState(), "inspect the project");
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "I will ",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "check.",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "pwd" },
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "Done.",
        seq: 5,
    });
    state = applyAgentUpdate(state, { type: "turn_finished", seq: 6 });

    expect(state.working).toBe(false);
    expect(state.entries).toEqual([
        { kind: "user", text: "inspect the project" },
        { kind: "assistant", text: "I will check." },
        { kind: "tool_header", header: "Ran", text: "Ran" },
        { kind: "tool", header: "Ran", prefix: "  └ ", text: "pwd" },
        { kind: "assistant", text: "Done." },
    ]);
});

test("TUI tool headers are bold and change tense when work finishes", () => {
    let state = applyAgentUpdate(beginTuiTurn(createTuiState(), "run it"), {
        type: "tool_started",
        tool: "bash",
        args: { command: "bun test" },
        seq: 1,
    });

    expect(state.entries.map(entryLine)).toEqual([
        "run it",
        "Running",
        "  └ bun test",
    ]);
    const liveHeader = state.entries[1]!;
    expect(renderTuiEntry(liveHeader).chunks[1]?.attributes).not.toBe(0);

    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        output: "",
        isError: false,
        seq: 2,
    });

    expect(state.entries.map(entryLine)).toEqual([
        "run it",
        "+ Ran",
        "  │ bun test",
        "  └ (no output)",
    ]);
});

test("exit tags stay neutral on live and replayed tool rows", () => {
    let live = applyAgentUpdate(beginTuiTurn(createTuiState(), "run it"), {
        type: "tool_started",
        tool: "bash",
        args: { command: "false" },
        seq: 1,
    });
    live = applyAgentUpdate(live, {
        type: "tool_finished",
        tool: "bash",
        output: "failed",
        isError: true,
        exitCode: 7,
        seq: 2,
    });
    const liveHeader = live.entries.find((entry) => entry.kind === "tool_header");
    const liveCall = live.entries.find((entry) => entry.kind === "tool" && entry.result !== true);
    expect(liveHeader?.text).toBe("+ Ran · exit 7");
    expect(liveCall?.text).toBe("false · exit 7");
    if (liveCall?.kind !== "tool") throw new Error("Expected completed tool row");
    expect(renderTuiEntry(liveCall).chunks.every((chunk) =>
        chunk.fg?.toString() !== parseColor(TUI_DANGER).toString()
    )).toBe(true);

    const replay = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "bash", args: { command: "false" } },
            { kind: "tool_result", tool: "bash", output: "failed", isError: true, exitCode: 7 },
        ],
        seq: 3,
    });
    expect(replay.entries.find((entry) => entry.kind === "tool_header")?.text)
        .toBe("+ Ran · exit 7");
    expect(replay.entries.find((entry) => entry.kind === "tool" && entry.result !== true)?.text)
        .toBe("false · exit 7");
});

test("exit summaries fold repeated and capped codes without changing failure headings", () => {
    let state = beginTuiTurn(createTuiState(), "run group");
    for (const [command, exitCode, seq] of [
        ["one", 2, 1], ["two", 2, 3], ["three", 3, 5], ["four", 4, 7], ["five", 5, 9],
    ] as const) {
        state = applyAgentUpdate(state, {
            type: "tool_started", tool: "bash", args: { command }, seq,
        });
        state = applyAgentUpdate(state, {
            type: "tool_finished", tool: "bash", isError: true, exitCode, seq: seq + 1,
        });
    }
    const header = state.entries.find((entry) => entry.kind === "tool_header");
    expect(header?.text).toBe("Ran · exit 2 ×2 · exit 3 · exit 4 · +1");
    expect(state.entries.filter((entry) => entry.kind === "tool" && entry.result !== true)
        .map((entry) => entry.text)).toEqual([
        "one · exit 2", "two · exit 2", "three · exit 3", "four · exit 4", "five · exit 5",
    ]);

    const old = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "bash", args: { command: "legacy" } },
            { kind: "tool_result", tool: "bash", output: "old", isError: true },
        ],
        seq: 11,
    });
    expect(old.entries.find((entry) => entry.kind === "tool_header")?.text).toBe("+ Ran");
    expect(old.entries.find((entry) => entry.kind === "tool" && entry.result !== true)?.text)
        .toBe("legacy · failed");
});

test("bash errors without an exit code are tagged live and after replay", () => {
    let live = applyAgentUpdate(createTuiState(), {
        type: "tool_started", tool: "bash", args: { command: "missing" }, seq: 1,
    });
    live = applyAgentUpdate(live, {
        type: "tool_finished", tool: "bash", output: "could not start", isError: true, seq: 2,
    });
    expect(live.entries.find((entry) => entry.kind === "tool_header")?.text).toBe("+ Ran");
    expect(live.entries.find((entry) => entry.kind === "tool" && entry.result !== true)?.text)
        .toBe("missing · failed");
    const replay = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "bash", args: { command: "missing" } },
            { kind: "tool_result", tool: "bash", output: "could not start", isError: true },
        ],
        seq: 3,
    });
    expect(replay.entries.find((entry) => entry.kind === "tool_header")?.text).toBe("+ Ran");
    expect(replay.entries.find((entry) => entry.kind === "tool" && entry.result !== true)?.text)
        .toBe("missing · failed");
});

test("zero exits add no tag and nonzero exits do not promote failed tool rows", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started", tool: "edit", args: { path: "map.txt" }, seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished", tool: "edit", output: "Updated", isError: true, exitCode: 4, seq: 2,
    });
    expect(state.entries.find((entry) => entry.kind === "tool_header")?.text)
        .toBe("+ Edited · exit 4");
    expect(state.entries.some((entry) => entry.kind === "tool_header" && entry.text.includes("Failed")))
        .toBe(false);

    const success = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "bash", args: { command: "true" } },
            { kind: "tool_result", tool: "bash", output: "ok", isError: false, exitCode: 0 },
        ],
        seq: 3,
    });
    expect(success.entries.some((entry) => entry.kind === "tool" && entry.text.includes("exit")))
        .toBe(false);
});

test("a confirmed process kill shows one exit tag live and after replay", () => {
    const args = { action: "kill", process_id: "p-1" };
    let live = applyAgentUpdate(createTuiState(), {
        type: "tool_started", tool: "process", args, seq: 1,
    });
    live = applyAgentUpdate(live, {
        type: "tool_finished", tool: "process", output: "killed",
        isError: false, exitCode: 137, processId: "p-1", seq: 2,
    });
    const replay = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "process", args },
            { kind: "tool_result", tool: "process", output: "killed",
                isError: false, exitCode: 137, processId: "p-1" },
        ],
        seq: 3,
    });
    for (const state of [live, replay]) {
        expect(state.entries.find((entry) => entry.kind === "tool_header")?.text)
            .toBe("+ Worked · exit 137");
        expect(state.entries.find((entry) => entry.kind === "tool" && entry.result !== true)?.text)
            .toBe("process kill p-1 · exit 137");
    }
});

test("withheld results stay Did not run and hide their exit code", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "bash", args: { command: "not-run" } },
            { kind: "tool_result", tool: "bash", output: "Denied", isError: true, withheld: true, exitCode: 9 },
        ],
        seq: 1,
    });
    expect(state.entries.find((entry) => entry.kind === "tool_header")?.text).toBe("+ Did not run");
    expect(state.entries.some((entry) => entry.kind === "tool" && entry.text.includes("exit"))).toBe(false);
    expect(state.entries.some((entry) => entry.kind === "tool" && entry.text.includes("failed"))).toBe(false);

    const grouped = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "tool", tool: "bash", args: { command: "ran" } },
            { kind: "tool_result", tool: "bash", output: "failed", isError: true, exitCode: 3 },
            { kind: "tool", tool: "bash", args: { command: "withheld" } },
            { kind: "tool_result", tool: "bash", output: "Denied", isError: true, withheld: true, exitCode: 9 },
        ],
        seq: 2,
    });
    const groupedHeaders = grouped.entries.filter((entry) => entry.kind === "tool_header");
    expect(groupedHeaders.map((entry) => entry.text)).toEqual([
        "+ Ran · exit 3", "+ Did not run",
    ]);
    expect(grouped.entries.some((entry) => entry.kind === "tool" && entry.text.includes("exit 9")))
        .toBe(false);
});

test("TUI describes a live subagent as delegating", () => {
    const state = applyAgentUpdate(beginTuiTurn(createTuiState(), "delegate"), {
        type: "tool_started",
        tool: "subagent",
        args: { description: "Inspect the renderer" },
        seq: 1,
    });

    expect(state.entries.map(entryLine)).toEqual([
        "delegate",
        "Delegating",
        "  └ Inspect the renderer",
    ]);
});

test("a group stays live until every tool in it finishes", () => {
    let state = beginTuiTurn(createTuiState(), "inspect");
    for (const [command, seq] of [["pwd", 1], ["ls", 2]] as const) {
        state = applyAgentUpdate(state, {
            type: "tool_started",
            tool: "bash",
            args: { command },
            seq,
        });
    }

    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        seq: 3,
    });
    expect(entryLine(state.entries[1]!)).toBe("Running");

    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });
    expect(state.entries.map(entryLine)).toEqual([
        "inspect",
        "Ran",
        "  └ pwd",
        "    ls",
    ]);
});

test("a running bash call's description replaces the live header", () => {
    let state = applyAgentUpdate(beginTuiTurn(createTuiState(), "run it"), {
        type: "tool_started",
        tool: "bash",
        args: {
            command: "git log --oneline | head -5",
            description: "  Show the five\nlatest commits ",
        },
        seq: 1,
    });

    expect(state.entries[1]).toMatchObject({
        header: "Running",
        text: "Show the five latest commits",
    });
    expect(state.entries[2]).toMatchObject({
        text: "git log --oneline | head -5",
    });

    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        output: "abc123 first",
        isError: false,
        seq: 2,
    });

    expect(state.entries.map(entryLine)).toEqual([
        "run it",
        "+ Ran",
        "  │ git log --oneline | head -5",
        "  └ abc123 first",
    ]);
    expect(state.entries[2]).not.toHaveProperty("activity");
});

test("a bash call with a blank description keeps the Running header", () => {
    const state = applyAgentUpdate(beginTuiTurn(createTuiState(), "run it"), {
        type: "tool_started",
        tool: "bash",
        args: { command: "bun test ", description: " \n " },
        seq: 1,
    });

    expect(state.entries.map(entryLine)).toEqual([
        "run it",
        "Running",
        "  └ bun test",
    ]);
});

test("a live group shows the latest running call's description", () => {
    let state = beginTuiTurn(createTuiState(), "inspect");
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "pwd", description: "Print the directory" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "date", description: "Print the date" },
        seq: 2,
    });
    expect(state.entries[1]).toMatchObject({ text: "Print the date" });

    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        seq: 3,
    });
    expect(state.entries[1]).toMatchObject({ text: "Print the date" });

    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });
    expect(state.entries.map(entryLine)).toEqual([
        "inspect",
        "Ran",
        "  └ pwd",
        "    date",
    ]);
});

test("TUI clears retry activity when a turn finishes", () => {
    const retrying = applyAgentUpdate(createTuiState(), {
        type: "model_activity",
        phase: "retrying",
        model: "test",
        nextAttempt: 2,
        maxAttempts: 3,
        delayMs: 500,
        retryAt: "2026-07-29T17:00:00.500Z",
        failure: { kind: "timeout" },
        seq: 1,
    });

    const finished = applyAgentUpdate(retrying, {
        type: "turn_finished",
        seq: 2,
    });

    expect(finished.modelActivity).toBeUndefined();
});

test("TUI shows the same edit diff live and from history", () => {
    const presentation = {
        kind: "unified_diff" as const,
        path: "notes.txt",
        patch: "--- notes.txt\n+++ notes.txt\n@@ -1,1 +1,1 @@\n-old\n+new\n",
    };
    const live = applyAgentUpdate(createTuiState(), {
        type: "tool_presentation",
        tool: "edit",
        presentation,
        seq: 1,
    });
    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "presentation", presentation }],
        seq: 1,
    });

    expect(live.entries).toEqual(replayed.entries);
    expect(live.entries).toEqual([{
        kind: "diff",
        text: "notes.txt",
        path: "notes.txt",
        patch: presentation.patch,
    }]);
});

test("TUI shows scratch checklists and scratch notes live and from history", () => {
    const checklist = {
        kind: "checklist" as const,
        path: "/tmp/vera/session/todo.md",
        title: "Raid",
        items: [
            { text: "Chart the reef", done: true, justDone: true as const },
            { text: "Steal the lantern", done: false },
        ],
    };
    const note = {
        kind: "unified_diff" as const,
        path: "/tmp/vera/session/findings.md",
        patch: "--- a\n+++ b\n@@ -0,0 +1,1 @@\n+gulls\n",
        scratch: true as const,
    };
    setTuiWorkspaceRoot("/work/harbour");
    try {
        const live = [checklist, note].reduce(
            (state, presentation, index) => applyAgentUpdate(state, {
                type: "tool_presentation",
                tool: "write",
                presentation,
                seq: index + 1,
            }),
            createTuiState(),
        );
        const replayed = applyAgentUpdate(createTuiState(), {
            type: "history",
            entries: [
                { kind: "presentation", presentation: checklist },
                { kind: "presentation", presentation: note },
            ],
            seq: 1,
        });

        expect(live.entries).toEqual(replayed.entries);
        expect(live.entries).toEqual([
            {
                kind: "notice",
                text: "Raid  1/2 · /tmp/vera/session/todo.md\n✓ Chart the reef\n○ Steal the lantern",
                checklist,
            },
            { kind: "notice", tone: "soft", text: "Updated notes · /tmp/vera/session/findings.md" },
        ]);
    } finally {
        setTuiWorkspaceRoot(process.cwd());
    }
});

test("@core TUI draws a tool notice's text and leaves its link to other clients", () => {
    const presentation = {
        kind: "tool_notice" as const,
        text: "Artifact page: http://127.0.0.1:8372/x/vera.artifacts/artifacts?session=s1&artifact=raid",
        link: { title: "Raid", page: "/x/vera.artifacts/artifacts", query: { session: "s1", artifact: "raid" } },
        action: "open_browser" as const,
    };
    const live = applyAgentUpdate(createTuiState(), { type: "tool_presentation", tool: "artifact_write", presentation, seq: 1 });
    const replayed = applyAgentUpdate(createTuiState(), { type: "history", entries: [{ kind: "presentation", presentation }], seq: 1 });
    expect(live.entries).toEqual([{ kind: "notice", text: presentation.text }]);
    expect(replayed.entries).toEqual(live.entries);
    expect(plainText(renderTuiEntry(live.entries[0]!))).toBe(presentation.text);
});

test("TUI shows multiline tool notices live and from history", () => {
    const presentation = {
        kind: "tool_notice" as const,
        text: "┌──────┐\n│ Vera │\n└──────┘",
    };
    const live = applyAgentUpdate(createTuiState(), {
        type: "tool_presentation",
        tool: "render_d2",
        presentation,
        seq: 1,
    });
    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "presentation", presentation }],
        seq: 1,
    });

    expect(live.entries).toEqual(replayed.entries);
    expect(live.entries).toEqual([{
        kind: "notice",
        text: presentation.text,
    }]);
    expect(plainText(renderTuiEntry(live.entries[0]!))).toBe(
        presentation.text,
    );
});

test("TUI shows an inbox count without exposing message metadata", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "notice",
        key: "inbox",
        count: 3,
        seq: 1,
    });

    expect(state.entries).toEqual([{
        kind: "inbox",
        text: "3 unread inbox entries",
    }]);
    expect(plainText(renderTuiEntry(state.entries[0]!))).toBe(
        "〰 Agent inbox 〰\n  3 unread inbox entries",
    );
});

test("TUI drops an extension notice that carries facts, even under a core key", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "notice",
        key: "inbox",
        count: 1,
        source: "vera.cache",
        facts: { calls: 20 },
        seq: 1,
    });

    expect(state.entries).toEqual([]);
});

test("@core an extension notice stays when the turn's history arrives", () => {
    let state = applyAgentUpdate(beginTuiTurn(createTuiState(), "plot a course"), {
        type: "assistant_delta",
        text: "Due west.",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "notice",
        key: "extension",
        count: 1,
        text: "Crows spotted off the port bow",
        source: "vera.crows",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "plot a course" },
            { kind: "assistant", text: "Due west." },
        ],
        seq: 3,
    });

    expect(state.entries.map((entry) => [entry.kind, entry.text])).toEqual([
        ["user", "plot a course"],
        ["assistant", "Due west."],
        ["notice", "Crows spotted off the port bow"],
    ]);
});

test("TUI replaces an old inbox count with the current count", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "notice",
        key: "inbox",
        count: 1,
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "notice",
        key: "inbox",
        count: 2,
        seq: 2,
    });

    expect(state.entries).toEqual([{
        kind: "inbox",
        text: "2 unread inbox entries",
    }]);
});

test("TUI shows model failures when a turn finishes", () => {
    const state = applyAgentUpdate(
        beginTuiTurn(createTuiState(), "testing"),
        {
            type: "turn_finished",
            error: "Kimi only supports reasoning max",
            seq: 1,
        },
    );

    expect(state.working).toBe(false);
    expect(state.entries.at(-1)).toEqual({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "model_request_failed",
            "Kimi only supports reasoning max",
        ),
    });

    const aborted = applyAgentUpdate(
        beginTuiTurn(createTuiState(), "testing"),
        {
            type: "turn_finished",
            outcome: "aborted",
            seq: 2,
        },
    );
    expect(aborted.entries.at(-1)).toEqual({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "turn_interrupted",
            "Interrupted",
        ),
    });

    const steered = applyAgentUpdate(
        beginTuiTurn(createTuiState(), "testing"),
        {
            type: "turn_finished",
            outcome: "aborted",
            steered: true,
            seq: 3,
        },
    );
    expect(steered.entries.at(-1)).toEqual({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "turn_interrupted",
            "Stopped for your message",
        ),
    });
});

test("TUI draws attachment failures as errors", () => {
    const state = applyAgentUpdate(
        beginTuiTurn(createTuiState(), "inspect image"),
        {
            type: "turn_finished",
            error: "Image attachment unavailable: the selected model provider "
                + "does not support image input",
            seq: 1,
        },
    );

    expect(state.entries.at(-1)).toEqual({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "attachment_failed",
            "the selected model provider does not support image input",
        ),
    });
});

test("TUI stops working when the resident agent fails", () => {
    const state = applyAgentUpdate(
        queueTuiPrompt(
            beginTuiTurn(createTuiState(), "testing"),
            "do not send after failure",
        ),
        {
            type: "agent_failed",
            failureId: "failure-1",
            detail: "Resident agent stopped unexpectedly",
            seq: 1,
        },
    );

    expect(state.working).toBe(false);
    expect(state.queuedPrompts).toEqual([]);
    expect(state.entries.at(-1)).toEqual({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "resident_agent_stopped",
            "Resident agent stopped unexpectedly",
        ),
    });
});

test("TUI connection failure stops work and preserves unconfirmed prompts", () => {
    const connected = applyAgentUpdate(
        queueTuiPrompt(
            beginTuiTurn(createTuiState(), "active prompt"),
            "queued prompt",
        ),
        {
            type: "tool_started",
            tool: "bash",
            args: { command: "sleep 1" },
            seq: 1,
        },
    );
    const state = failTuiConnection(connected);

    expect(state.working).toBe(false);
    expect(state.queuedPrompts).toEqual([
        { content: "queued prompt", state: "held" },
    ]);
    expect(state.queueDraining).toBe(false);
    expect(entryLine(state.entries[1]!)).toBe("Ran");
    // Disconnection is status-line state, so the transcript gains no row.
    expect(state.entries).toHaveLength(connected.entries.length);
});

test("TUI restores an interrupted turn from history as a notice", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "error", outcome: "aborted" }],
        seq: 1,
    });

    expect(state.entries).toEqual([{
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic("turn_interrupted", "Interrupted"),
    }]);
});

test("TUI restores a turn stopped by a queue release from history", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "error", outcome: "aborted", steered: true }],
        seq: 1,
    });

    expect(state.entries).toEqual([{
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "turn_interrupted",
            "Stopped for your message",
        ),
    }]);
});

test("TUI keeps model failures restored from canonical history", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "error", detail: "rate limited after retries" }],
        seq: 1,
    });

    expect(state.entries).toEqual([{
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "model_request_failed",
            "rate limited after retries",
        ),
    }]);

    const fallback = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "error" }],
        seq: 2,
    });
    expect(fallback.entries.at(-1)).toEqual({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "model_request_failed",
            "Model request failed",
        ),
    });
});

test("TUI applies canonical history and prompts from other clients", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "user", text: "inspect" },
            { kind: "assistant", text: "Checking." },
            { kind: "tool", tool: "read", args: { path: "note.txt" } },
        ],
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "user_prompt",
        content: "continue",
        seq: 4,
    });

    expect(state.entries).toEqual([
        { kind: "user", text: "inspect" },
        { kind: "assistant", text: "Checking." },
        { kind: "tool_header", header: "Explored", text: "Explored" },
        {
            kind: "tool",
            header: "Explored",
            prefix: "  └ ",
            text: "Read note.txt",
        },
        { kind: "user", text: "continue" },
    ]);
});

test("TUI renders a background completion without starting a turn", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "task_notification",
        deliveryId: "completion:child-1",
        sourceAgentId: "child-1",
        content: "The tests pass.",
        seq: 1,
    });

    expect(state.working).toBe(false);
    expect(state.entries).toEqual([{
        kind: "notification",
        text: "Async subagent child-1:\nThe tests pass.",
        delivery: { id: "completion:child-1", late: false },
    }]);
    const working = applyAgentUpdate(
        beginTuiTurn(createTuiState(), "keep working"),
        {
            type: "task_notification",
            deliveryId: "completion:child-1",
            sourceAgentId: "child-1",
            content: "The tests pass.",
            seq: 1,
        },
    );
    expect(working.working).toBe(true);
});

test("TUI identifies an async subagent attention request", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "task_notification",
        deliveryId: "attention:child-1:message-1",
        sourceAgentId: "child-1",
        content: "Which file should I inspect?",
        kind: "attention",
        seq: 1,
    });

    expect(state.entries).toEqual([{
        kind: "notification",
        text: "Async subagent child-1 needs attention:\nWhich file should I inspect?",
        delivery: { id: "attention:child-1:message-1", late: false },
    }]);
});

test("TUI shows an extension's message as its own text, live and after a history refresh", () => {
    const text = "Scout report: a crow is carrying a shiny button toward Skull Rock.";
    const live = applyAgentUpdate(createTuiState(), {
        type: "task_notification",
        deliveryId: "inbox:1",
        sourceAgentId: "example.scout",
        content: text,
        kind: "attention",
        sourceKind: "extension",
        seq: 1,
    });
    expect(live.entries).toEqual([{
        kind: "notification", text, delivery: { id: "inbox:1", late: false },
    }]);

    const refreshed = applyAgentUpdate(live, {
        type: "history",
        entries: [
            {
                id: "m1#0",
                kind: "delivery",
                deliveryId: "inbox:1",
                sourceAgentId: "example.scout",
                deliveryKind: "attention",
                content: text,
                sourceKind: "extension",
            },
            {
                id: "m2#0",
                kind: "delivery",
                deliveryId: "attention:child-1:message-1",
                sourceAgentId: "child-1",
                deliveryKind: "attention",
                content: "Which file should I inspect?",
            },
        ],
        seq: 2,
    });
    expect(refreshed.entries).toEqual([
        {
            kind: "notification", text, entryId: "m1#0",
            delivery: { id: "inbox:1", late: false },
        },
        {
            kind: "notification",
            text: "Async subagent child-1 needs attention:\nWhich file should I inspect?",
            entryId: "m2#0",
            delivery: { id: "attention:child-1:message-1", late: false },
        },
    ]);
});

test("TUI state keeps host-reported model settings", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "model_settings",
        requestId: "settings-1",
        settings: { model: "next-model", reasoningEffort: "high" },
        pending: false,
        seq: 1,
    });

    expect(state.modelSettings).toEqual({
        model: "next-model",
        reasoningEffort: "high",
    });
    expect(state.entries).toEqual([]);
});

test("a refusal is left to the caller that knows what was asked for", () => {
    // The notice naming the provider, model and effort is written where the
    // request was made. A line here could only say that something was refused.
    for (const reason of ["invalid", "unavailable"] as const) {
        const state = applyAgentUpdate(createTuiState(), {
            type: "model_settings_rejected",
            requestId: `settings-${reason}`,
            reason,
            seq: 1,
        });
        expect(state.entries).toEqual([]);
    }
});

test("admission progress rewrites one checklist entry in place", () => {
    let state = beginTuiAdmission(
        createTuiState(),
        "pool-1",
        "openrouter/z-ai/glm-5.2",
    );
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]?.text).toBe("Verifying openrouter/z-ai/glm-5.2…");

    state = applyAgentUpdate(state, {
        type: "pool_admission_progress",
        requestId: "pool-1",
        step: "reach",
        label: "endpoint reachable",
        status: "running",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "pool_admission_progress",
        requestId: "pool-1",
        step: "reach",
        label: "endpoint reachable",
        status: "passed",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "pool_admission_progress",
        requestId: "pool-1",
        step: "tools",
        label: "tool calls",
        status: "running",
        seq: 3,
    });

    // One entry, rewritten: a step that ran and passed holds one row, not two.
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]?.text).toBe(
        "Verifying openrouter/z-ai/glm-5.2…\n"
            + "  ✓ endpoint reachable\n"
            + "  … tool calls",
    );
});

test("an added verdict waits for the snapshot to report verified levels", () => {
    let state = beginTuiAdmission(createTuiState(), "pool-1", "or/glm");
    state = applyAgentUpdate(state, {
        type: "pool_admission_result",
        requestId: "pool-1",
        provider: "or",
        model: "glm",
        verdict: "added",
        seq: 1,
    });
    expect(state.entries[0]?.text).toContain("Kept in your favorites");

    state = applyAgentUpdate(state, {
        type: "model_settings",
        requestId: "settings-1",
        settings: {
            model: "glm",
            reasoningEffort: "high",
            pooled: [{
                provider: "or",
                model: "glm",
                label: "GLM",
                available: true,
                verified: true,
                levels: [
                    { id: "low", label: "Low" },
                    { id: "high", label: "High" },
                ],
            }],
        },
        pending: false,
        seq: 2,
    });
    expect(state.entries[0]?.text)
        .toContain("Kept in your favorites (2 levels verified)");
    // Settled rather than dropped: the dialog showing this verdict still
    // renders from the record.
    expect(state.admission?.settled).toBe(true);
    expect(state.admission?.verifiedLevels).toBe(2);
});

test("failed admission verdicts carry the reason and invite a retry", () => {
    let state = beginTuiAdmission(createTuiState(), "pool-1", "or/glm");
    state = applyAgentUpdate(state, {
        type: "pool_admission_result",
        requestId: "pool-1",
        provider: "or",
        model: "glm",
        verdict: "incompatible",
        reason: "no tool calling",
        seq: 1,
    });
    expect((state.entries[0] as { diagnostic?: { message: string } })
        ?.diagnostic?.message)
        .toContain("Not pinned, incompatible: no tool calling");
    expect(state.admission?.settled).toBe(true);

    let retried = beginTuiAdmission(createTuiState(), "pool-2", "or/glm");
    retried = applyAgentUpdate(retried, {
        type: "pool_admission_result",
        requestId: "pool-2",
        provider: "or",
        model: "glm",
        verdict: "unavailable",
        reason: "provider timeout",
        statusCode: 503,
        seq: 1,
    });
    expect((retried.entries[0] as { diagnostic?: { message: string } })
        ?.diagnostic?.message).toContain(
        "Provider unavailable (HTTP 503): provider timeout. "
            + "Select the model again to retry.",
    );
});

test("TUI state keeps host-reported permissions", () => {
    const inspection = {
        selected: {
            name: "full_access",
            rules: [],
            defaultOutcome: "allow",
        },
        availableModes: ["ask", "auto", "full_access"],
        activeGrants: [],
    } as const;
    const state = applyAgentUpdate(createTuiState(), {
        type: "permissions",
        requestId: "permissions-1",
        mode: "full_access",
        pending: false,
        inspection,
        seq: 1,
    });

    expect(state.approvalMode).toBe("full_access");
    expect(state.permissionInspection).toEqual(inspection);
    expect(state.entries).toEqual([]);
});

test("TUI state keeps the new permission mode and shows a sync warning", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "permissions",
        requestId: "permissions-sync",
        mode: "readonly",
        pending: false,
        warning: "The permission change took effect, but synchronizing it failed.",
        seq: 1,
    });

    expect(state.approvalMode).toBe("readonly");
    expect(state.entries).toEqual([
        {
            kind: "notice",
            text: "The permission change took effect, but synchronizing it failed.",
            liveOnly: true,
        },
    ]);
});

test("TUI state keeps context usage across measurement and replay", () => {
    let state = applyAgentUpdate(beginTuiTurn(createTuiState(), "go"), {
        type: "context",
        measurement: { tokens: 64_500, capacity: 258_000, estimated: true },
        seq: 1,
    });
    expect(state.context).toEqual({
        tokens: 64_500,
        capacity: 258_000,
        estimated: true,
    });

    // The provider's own count for the same request supersedes the estimate.
    state = applyAgentUpdate(state, {
        type: "context",
        measurement: { tokens: 61_902, capacity: 258_000, estimated: false },
        seq: 2,
    });
    expect(state.context?.estimated).toBe(false);

    state = applyAgentUpdate(state, {
        type: "history",
        entries: [],
        context: { tokens: 70_000, capacity: 258_000, estimated: false },
        seq: 1,
    });
    expect(state.context?.tokens).toBe(70_000);
});

test("TUI does not duplicate its optimistic user prompt", () => {
    const state = applyAgentUpdate(
        beginTuiTurn(createTuiState(), "inspect"),
        { type: "user_prompt", content: "inspect", seq: 1 },
    );

    expect(state.entries).toEqual([{ kind: "user", text: "inspect" }]);
});

test("TUI entries render with kind-specific prefixes", () => {
    expect(plainText(renderTuiEntry({ kind: "user", text: "hi\nthere" })))
        .toBe("hi\nthere");
    expect(plainText(renderTuiEntry({ kind: "tool_header", text: "Ran" })))
        .toBe("  Ran");
    expect(
        plainText(renderTuiEntry({ kind: "tool", prefix: "  └ ", text: "pwd" })),
    )
        .toBe("  └ pwd");
    expect(plainText(renderTuiEntry({ kind: "notice", text: "Engine error" })))
        .toBe("Engine error");
    expect(plainText(renderTuiEntry({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "model_request_failed",
            "Model request failed",
        ),
    }))).toBe("MODEL REQUEST FAILED\nModel request failed");
    expect(plainText(renderTuiEntry({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "resident_agent_stopped",
            "Resident agent stopped unexpectedly",
        ),
    }))).toBe("AGENT STOPPED\nResident agent stopped unexpectedly");
});

test("tool rows accent semantic actions and mute their targets", () => {
    const rendered = renderTuiEntry({
        kind: "tool",
        prefix: "  └ ",
        text: "Search activity in clients/tui",
    });
    const chunkFor = (text: string) => rendered.chunks.find((chunk) =>
        chunk.text.toString() === text
    );

    expect(chunkFor("  └ ")?.fg).toEqual(parseColor(TUI_MUTED));
    expect(chunkFor("Search")?.fg).toEqual(parseColor(TUI_ACCENT));
    expect(chunkFor(" activity in clients/tui")?.fg)
        .toEqual(parseColor(TUI_MUTED));
});

test("identical diagnostics collapse in place with a count", () => {
    let state = createTuiState();
    for (let attempt = 0; attempt < 10; attempt += 1) {
        state = appendTuiDiagnostic(
            state,
            "file_skipped",
            "Skipped a file",
        );
    }

    expect(state.entries).toHaveLength(1);
    expect(plainText(renderTuiEntry(state.entries[0]!)))
        .toBe("Skipped a file (×10)");
});

test("TUI tool entries keep their whole argument", () => {
    const state = applyAgentUpdate(beginTuiTurn(createTuiState(), "go"), {
        type: "tool_started",
        tool: "bash",
        args: { command: "x".repeat(100) },
        seq: 1,
    });

    expect(state.entries.at(-1)?.text).toBe("x".repeat(100));
});

test("a pathological tool argument is still bounded", () => {
    const state = applyAgentUpdate(beginTuiTurn(createTuiState(), "go"), {
        type: "tool_started",
        tool: "bash",
        args: { command: "x".repeat(9000) },
        seq: 1,
    });

    expect(state.entries.at(-1)?.text).toBe(`${"x".repeat(1999)}…`);
});

test("a folded tool header bounds the command it shows", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "bash",
        args: { command: "x".repeat(200) },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        output: Array.from({ length: 8 }, () => "output").join("\n"),
        seq: 2,
    });

    const header = state.entries[0];
    expect(header?.kind).toBe("tool_header");
    expect(header?.kind === "tool_header" ? header.command : undefined)
        .toBe(`${"x".repeat(95)}…`);
});

test("a folded tool header flattens a multi-line command", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "bash",
        args: { command: "bun -e '\nconsole.log(1);\n'" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        output: Array.from({ length: 8 }, () => "output").join("\n"),
        seq: 2,
    });

    const header = state.entries[0];
    expect(header?.kind).toBe("tool_header");
    expect(header?.kind === "tool_header" ? header.command : undefined)
        .toBe("bun -e ' console.log(1); '");
});

test("a long completed tool group folds and the detail toggle reopens it", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "list",
        args: { path: "/workspace" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "list",
        output: Array.from(
            { length: 10 },
            (_, index) => `file-${index}`,
        ).join("\n"),
        seq: 2,
    });

    expect(state.entries[0]).toMatchObject({
        kind: "tool_header",
        text: "+ Explored",
        command: "List /workspace",
        detailLines: 11,
        detailPreview: "  └ file-0",
        expanded: false,
    });
    expect(plainText(renderTuiEntry(state.entries[0]!)))
        .toBe([
            "  Explored  List /workspace  Ctrl+T details",
            "  └ file-0",
        ].join("\n"));
    expect(state.entries.slice(1).every((entry) =>
        entry.kind === "tool" && entry.hidden === true
    )).toBe(true);

    state = toggleTuiToolDetails(state);
    expect(state.entries[0]).toMatchObject({
        text: "- Explored",
        expanded: true,
    });
    expect(state.entries[0]).not.toHaveProperty("detailPreview");
    expect(state.entries[0]).not.toHaveProperty("command");
    expect(state.entries.slice(1).every((entry) =>
        entry.kind === "tool" && entry.hidden === undefined
    )).toBe(true);

    state = toggleTuiToolDetails(state);
    expect(state.entries[0]).toMatchObject({
        text: "+ Explored",
        expanded: false,
    });
    expect(state.entries.slice(1).every((entry) =>
        entry.kind === "tool" && entry.hidden === true
    )).toBe(true);
});

test("a folded multi-file preview keeps filenames instead of doubly truncating paths", () => {
    const first = "/Users/nash/Projects/Obsidian/Private/PROJECTS/Vera Agent/Vera 2 - In flight.md";
    const second = "/Users/nash/Projects/Obsidian/Private/PROJECTS/Vera Agent/index.md";
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "read",
        args: { path: first },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "read",
        args: { path: second },
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "read",
        output: "first",
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "read",
        output: "second",
        seq: 4,
    });

    expect(state.entries[0]).toMatchObject({
        kind: "tool_header",
        detailPreview: "  └ Read Vera 2 - In flight.md, Read index.md",
    });
    expect(state.entries.filter((entry) => entry.kind === "tool")
        .map((entry) => entry.text))
        .toEqual([
            `Read ${first}`,
            `Read ${second}`,
            "first",
            "second",
        ]);
});

test("a folded multi-file preview distinguishes matching filenames", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "read",
        args: { path: "/one/index.md" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "read",
        args: { path: "/two/index.md" },
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "read",
        output: "first",
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "read",
        output: "second",
        seq: 4,
    });

    expect(state.entries[0]).toMatchObject({
        detailPreview: "  └ Read one/index.md, Read two/index.md",
    });
});

test("a short completed tool result stays under its header", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "edit",
        args: { path: "/workspace/note.txt" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "edit",
        output: "ok",
        seq: 2,
    });

    expect(state.entries[0]).toMatchObject({
        kind: "tool_header",
        text: "+ Edited",
        command: "Edit /workspace/note.txt",
        detailLines: 2,
        detailPreview: "  └ ok",
        expanded: false,
    });
    expect(plainText(renderTuiEntry(state.entries[0]!)))
        .toBe([
            "  Edited  Edit /workspace/note.txt  Ctrl+T details",
            "  └ ok",
        ].join("\n"));
    expect(state.entries.slice(1).every((entry) =>
        entry.kind === "tool" && entry.hidden === true
    )).toBe(true);
});

function failedEditHeaders(state: TuiState): string[] {
    return state.entries.flatMap((entry) =>
        entry.kind === "tool_header" && entry.header !== undefined ? [entry.header] : []
    );
}

function failedEditRows(state: TuiState): TuiTextTranscriptEntry[] {
    return state.entries.filter((entry): entry is TuiTextTranscriptEntry => entry.kind === "tool");
}

function failedEditHistory(entries: TranscriptEntry[]): TuiState {
    return applyAgentUpdate(createTuiState(), { type: "history", entries, seq: 1 });
}

function startFailedEdit(state: TuiState, tool: string, path: string, seq: number): TuiState {
    return applyAgentUpdate(state, { type: "tool_started", tool, args: { path }, seq });
}

function finishFailedEdit(state: TuiState, tool: string, output: string, isError: boolean, seq: number): TuiState {
    return applyAgentUpdate(state, { type: "tool_finished", tool, output, isError, seq });
}

for (const tool of ["edit", "write"]) {
    test(`${tool} reports failure live and from history`, () => {
        let live = startFailedEdit(beginTuiTurn(createTuiState(), "go"), tool, "deck.txt", 1);
        expect(failedEditHeaders(live)).toEqual(["Editing"]);
        live = finishFailedEdit(live, tool, "Could not update the file", true, 2);
        expect(failedEditHeaders(live)).toEqual(["Failed"]);
        expect(failedEditRows(live).map((row) => row.text)).toEqual([
            `${tool === "edit" ? "Edit" : "Write"} deck.txt`,
            "Could not update the file",
        ]);
        const rebuilt = failedEditHistory([
            { kind: "tool", tool, args: { path: "deck.txt" } },
            { kind: "tool_result", tool, output: "Could not update the file", isError: true },
        ]);
        expect(failedEditHeaders(rebuilt)).toEqual(["Failed"]);
        expect(failedEditRows(rebuilt).map((row) => row.text))
            .toEqual(failedEditRows(live).map((row) => row.text));
        expect(plainText(renderTuiEntry(rebuilt.entries[0]!))).toContain("  Failed  ");
    });

    test(`${tool} success and withheld results keep their headings`, () => {
        let live = startFailedEdit(beginTuiTurn(createTuiState(), "go"), tool, "deck.txt", 1);
        live = finishFailedEdit(live, tool, "Updated", false, 2);
        expect(failedEditHeaders(live)).toEqual(["Edited"]);
        expect(failedEditHeaders(failedEditHistory([
            { kind: "tool", tool, args: { path: "deck.txt" } },
            { kind: "tool_result", tool, output: "Updated", isError: false },
        ]))).toEqual(["Edited"]);
        expect(failedEditHeaders(failedEditHistory([
            { kind: "tool", tool, args: { path: "deck.txt" } },
            { kind: "tool_result", tool, output: "Denied", isError: true, withheld: true },
        ]))).toEqual(["Did not run"]);
    });
}

test("other tool failures keep their existing headings and withheld calls do not run", () => {
    for (const [tool, args, header] of [
        ["read", { path: "deck.txt" }, "Explored"],
        ["grep", { pattern: "treasure", path: "deck.txt" }, "Explored"],
        ["list", { path: "deck" }, "Explored"],
        ["bash", { command: "false" }, "Ran"],
    ] as const) {
        let live = applyAgentUpdate(createTuiState(), { type: "tool_started", tool, args, seq: 1 });
        live = finishFailedEdit(live, tool, "Failed", true, 2);
        expect(failedEditHeaders(live)).toEqual([header]);
        expect(failedEditHeaders(failedEditHistory([
            { kind: "tool", tool, args },
            { kind: "tool_result", tool, output: "Failed", isError: true },
        ]))).toEqual([header]);
    }
    expect(failedEditHeaders(failedEditHistory([
        { kind: "tool", tool: "read", args: { path: "hold.txt" } },
        { kind: "tool_result", tool: "read", output: "Not run: session blocked", isError: true, withheld: true },
    ]))).toEqual(["Did not run"]);

    let processLive = applyAgentUpdate(createTuiState(), {
        type: "tool_started", tool: "process", args: { action: "kill", process_id: "p-1" }, seq: 1,
    });
    processLive = applyAgentUpdate(processLive, {
        type: "tool_finished", tool: "process", output: "Could not kill process", isError: true, seq: 2,
    });
    expect(failedEditHeaders(processLive)).toEqual(["Failed"]);

    const processFailure = failedEditHistory([
        { kind: "tool", tool: "process", args: { action: "kill", process_id: "p-1" } },
        { kind: "tool_result", tool: "process", output: "Could not kill process", isError: true },
    ]);
    expect(failedEditHeaders(processFailure)).toEqual(["Failed"]);
});

test("mixed completed and active edit calls retain distinct headings", () => {
    let live = beginTuiTurn(createTuiState(), "go");
    live = startFailedEdit(live, "edit", "failed.txt", 1);
    live = startFailedEdit(live, "write", "success.txt", 2);
    live = finishFailedEdit(live, "edit", "No match", true, 3);
    expect(failedEditHeaders(live)).toEqual(["Failed", "Editing"]);
    live = finishFailedEdit(live, "write", "Wrote file", false, 4);
    expect(failedEditHeaders(live)).toEqual(["Failed", "Edited"]);
    expect(failedEditRows(live).map((row) => row.text)).toEqual([
        "Edit failed.txt", "No match", "Write success.txt", "Wrote file",
    ]);
    const rebuilt = failedEditHistory([
        { kind: "tool", tool: "edit", args: { path: "failed.txt" } },
        { kind: "tool", tool: "write", args: { path: "success.txt" } },
        { kind: "tool", tool: "edit", args: { path: "blocked.txt" } },
        { kind: "tool_result", tool: "edit", output: "No match", isError: true },
        { kind: "tool_result", tool: "write", output: "Wrote file", isError: false },
        { kind: "tool_result", tool: "edit", output: "Not run: session blocked", isError: true, withheld: true },
    ]);
    expect(failedEditHeaders(rebuilt)).toEqual(["Failed", "Edited", "Did not run"]);
    expect(failedEditRows(rebuilt).map((row) => row.text)).toEqual([
        "Edit failed.txt", "No match", "Write success.txt", "Wrote file",
        "Edit blocked.txt", "Not run: session blocked",
    ]);
});

test("identical failed edits collapse without losing result text", () => {
    let live = beginTuiTurn(createTuiState(), "go");
    live = startFailedEdit(live, "edit", "deck.txt", 1);
    live = finishFailedEdit(live, "edit", "First failure", true, 2);
    live = startFailedEdit(live, "edit", "deck.txt", 3);
    live = finishFailedEdit(live, "edit", "Second failure", true, 4);
    const rebuilt = failedEditHistory([
        { kind: "tool", tool: "edit", args: { path: "deck.txt" } },
        { kind: "tool", tool: "edit", args: { path: "deck.txt" } },
        { kind: "tool_result", tool: "edit", output: "First failure", isError: true },
        { kind: "tool_result", tool: "edit", output: "Second failure", isError: true },
    ]);
    for (const state of [live, rebuilt]) {
        expect(failedEditHeaders(state)).toEqual(["Failed"]);
        expect(failedEditRows(state).filter((row) => row.result !== true)).toMatchObject([
            { text: "Edit deck.txt", repeat: 2 },
        ]);
        expect(failedEditRows(state).filter((row) => row.result === true).map((row) => row.text))
            .toEqual(["First failure", "Second failure"]);
    }
});

test("a classifier notice keeps consecutive failed calls in separate groups", () => {
    let state = startFailedEdit(createTuiState(), "edit", "deck.txt", 1);
    state = finishFailedEdit(state, "edit", "No match", true, 2);
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "write",
        decision: "allow",
        reason: "Writes the requested file.",
        riskLevel: "medium",
        userAuthorization: "high",
        seq: 3,
    });
    state = startFailedEdit(state, "write", "sail.txt", 4);
    state = finishFailedEdit(state, "write", "Cannot write", true, 5);
    const visible = state.entries.filter((entry) => entry.kind === "tool_header" || entry.kind === "review");
    expect(visible.map((entry) => entry.kind)).toEqual(["tool_header", "review", "tool_header"]);
    expect(failedEditHeaders(state)).toEqual(["Failed", "Failed"]);
});

test("repeated earlier calls keep their results before a failed edit on replay", () => {
    const rebuilt = failedEditHistory([
        { kind: "tool", tool: "read", args: { path: "deck.txt" } },
        { kind: "tool", tool: "read", args: { path: "deck.txt" } },
        { kind: "tool", tool: "edit", args: { path: "deck.txt" } },
        { kind: "tool_result", tool: "read", output: "First read", isError: false },
        { kind: "tool_result", tool: "read", output: "Second read", isError: false },
        { kind: "tool_result", tool: "edit", output: "No match", isError: true },
    ]);
    expect(failedEditHeaders(rebuilt)).toEqual(["Explored", "Failed"]);
    expect(failedEditRows(rebuilt).map((row) => row.text)).toEqual([
        "Read deck.txt", "First read", "Second read", "Edit deck.txt", "No match",
    ]);
});

test("a folded tool header reserves a blank marker and an expanded one uses a chevron", () => {
    expect(plainText(renderTuiEntry({
        kind: "tool_header",
        text: "+ Ran",
        command: "pwd",
        detailLines: 9,
        expanded: false,
        hint: true,
    }))).toBe("  Ran  pwd  Ctrl+T details");
    expect(plainText(renderTuiEntry({
        kind: "tool_header",
        text: "- Ran",
        command: "pwd",
        detailLines: 9,
        expanded: true,
        hint: true,
    }))).toBe("▾ Ran  pwd  Ctrl+T details");
});

test("the first detail toggle hides completed activity that is currently visible", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "tool_started",
        tool: "read",
        args: { path: "first.ts" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "read",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "pwd" },
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        seq: 4,
    });

    state = toggleTuiToolDetails(state);

    expect(state.toolDetailsExpanded).toBe(false);
    expect(state.entries
        .filter((entry) => entry.kind === "tool")
        .every((entry) => entry.kind === "tool" && entry.hidden === true))
        .toBe(true);
    expect(state.entries.filter((entry) => entry.kind === "tool_header")
        .map((entry) => entry.text))
        .toEqual(["+ Explored", "+ Ran"]);
    expect(state.entries.filter((entry) => entry.kind === "tool_header")
        .map((entry) => entry.kind === "tool_header" ? entry.hint : undefined))
        .toEqual([true, undefined]);
});

test("a run of tool calls hangs off the first one", () => {
    let state = beginTuiTurn(createTuiState(), "go");
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "pwd" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "read",
        args: { path: "note.txt" },
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "ok",
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "ls" },
        seq: 4,
    });

    expect(state.entries.map(entryLine)).toEqual([
        "go",
        "Running",
        "  └ pwd",
        "Exploring",
        "  └ Read note.txt",
        "ok",
        "Running",
        "  └ ls",
    ]);
});

test("an exploration sweep stays under one header as calls settle", () => {
    let state = createTuiState();
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "read",
        args: { path: "first.ts" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "read",
        output: "first content",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "list",
        args: { path: "src" },
        seq: 3,
    });

    // The first call is already settled, but the live second call continues
    // the same exploration group instead of opening a new header.
    expect(state.entries.filter((entry) => entry.kind === "tool_header"))
        .toHaveLength(1);
    expect(state.entries.find((entry) =>
        entry.kind === "tool" && entry.active === true
    )).toMatchObject({ text: "List src" });
    expect(state.entries[0]).toMatchObject({
        kind: "tool_header",
        text: "Exploring",
    });

    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "list",
        output: "file.ts",
        seq: 4,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "grep",
        args: { pattern: "TODO", path: "src" },
        seq: 5,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "grep",
        output: "match",
        seq: 6,
    });

    expect(state.entries.filter((entry) => entry.kind === "tool_header"))
        .toHaveLength(1);
    expect(state.entries[0]).toMatchObject({
        kind: "tool_header",
        text: "+ Explored",
    });
    expect(state.entries.slice(1).every((entry) =>
        entry.kind === "tool" && entry.hidden === true
    )).toBe(true);

    state = toggleTuiToolDetails(state);
    expect(state.entries.map(entryLine)).toEqual([
        "- Explored",
        "  │ Read first.ts",
        "  └ first content",
        "  │ List src",
        "  └ file.ts",
        "  │ Search TODO in src",
        "  └ match",
    ]);
});

test("a review between two calls does not break the run", () => {
    let state = beginTuiTurn(createTuiState(), "go");
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "pwd" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "bash",
        decision: "allow",
        reason: "Reads only.",
        riskLevel: "low",
        userAuthorization: "high",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "ls" },
        seq: 3,
    });

    expect(entryLine(state.entries.at(-1)!)).toBe("    ls");
});

test("a checkpoint over a reviewed run keeps the run and the review", () => {
    let state = beginTuiTurn(createTuiState(), "go");
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "pwd" },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "read",
        decision: "allow",
        reason: "Reads only.",
        riskLevel: "medium",
        userAuthorization: "high",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "read",
        args: { path: "note.txt" },
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "go" },
            { kind: "tool", tool: "bash", args: { command: "pwd" } },
            { kind: "tool", tool: "read", args: { path: "note.txt" } },
        ],
        seq: 4,
    });

    expect(state.entries.map((entry) => entry.kind)).toEqual([
        "user",
        "tool_header",
        "tool",
        "review",
        "tool_header",
        "tool",
    ]);
});

test("history threads a run the same way the live turn did", () => {
    let state = beginTuiTurn(createTuiState(), "go");
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "go" },
            { kind: "tool", tool: "bash", args: { command: "pwd" } },
            { kind: "tool", tool: "read", args: { path: "note.txt" } },
        ],
        seq: 1,
    });

    expect(state.entries.map(entryLine)).toEqual([
        "go",
        "Ran",
        "  └ pwd",
        "Explored",
        "  └ Read note.txt",
    ]);
});

test("TUI spacing compacts consecutive tools but preserves message boundaries", () => {
    const entries = [
        { kind: "user", text: "inspect" },
        { kind: "tool_header", header: "Ran", text: "Ran" },
        { kind: "tool", header: "Ran", prefix: "  └ ", text: "pwd" },
        { kind: "tool_header", header: "Explored", text: "Explored" },
        {
            kind: "tool",
            header: "Explored",
            prefix: "  └ ",
            text: "Read note.txt",
        },
        { kind: "tool_header", header: "Ran", text: "Ran" },
        { kind: "tool", header: "Ran", prefix: "  └ ", text: "ls" },
        { kind: "assistant", text: "Done." },
    ] as const;

    expect(entries.map((_, index) => tuiEntryMarginTop(entries, index)))
        .toEqual([0, 1, 0, 0, 0, 0, 0, 1]);
});

test("TUI spacing accepts separate message and activity-group gaps", () => {
    const entries = [
        { kind: "user", text: "inspect" },
        { kind: "tool_header", header: "Ran", text: "Ran" },
        { kind: "tool", header: "Ran", prefix: "  └ ", text: "pwd" },
        { kind: "tool_header", header: "Explored", text: "Explored" },
        { kind: "assistant", text: "Done." },
    ] as const;

    expect(entries.map((_, index) =>
        tuiEntryMarginTop(entries, index, { message: 2, toolGroup: 1 })
    )).toEqual([0, 2, 0, 1, 2]);
});

test("notices of one weight sit flush, and a receipt replaces its own", () => {
    const entries: readonly TuiTranscriptEntry[] = [
        { kind: "user", text: "theme" },
        { kind: "notice", text: "theme changed: synthwave", tone: "soft" },
        { kind: "notice", text: "theme changed: system", tone: "soft" },
        { kind: "notice", text: "sign in at https://example.test" },
        { kind: "notice", text: "connected", tone: "soft" },
    ];

    expect(entries.map((_, index) => tuiEntryMarginTop(entries, index)))
        .toEqual([0, 1, 0, 1, 1]);

    let state = createTuiState();
    for (const theme of ["synthwave", "system", "midnight-blue"]) {
        state = appendTuiNotice(state, `theme changed: ${theme}`, "soft", "theme");
    }
    expect(state.entries).toEqual([{
        kind: "notice",
        text: "theme changed: midnight-blue",
        tone: "soft",
        supersedes: "theme",
        liveOnly: true,
    }]);

    // A receipt only overwrites the one directly above it: anything in between
    // means the earlier receipt is history the user watched happen.
    state = appendTuiNotice(state, "connected", "soft");
    state = appendTuiNotice(state, "theme changed: synthwave", "soft", "theme");
    expect(state.entries).toHaveLength(3);
});

test("diagnostics stay compact while a fatal keeps a blank row above", () => {
    const entries: readonly TuiTranscriptEntry[] = [
        {
            kind: "notice",
            text: "",
            diagnostic: resolveTuiDiagnostic(
                "file_skipped",
                "Skipped a file",
            ),
        },
        {
            kind: "notice",
            text: "",
            diagnostic: resolveTuiDiagnostic(
                "model_request_failed",
                "Model request failed",
            ),
        },
        {
            kind: "notice",
            text: "",
            diagnostic: resolveTuiDiagnostic(
                "resident_agent_stopped",
                "Resident agent stopped",
            ),
        },
    ];

    const noGeneralSpacing = { message: 0, toolGroup: 0 };
    expect(entries.map((_, index) =>
        tuiEntryMarginTop(entries, index, noGeneralSpacing)
    )).toEqual([0, 0, 1]);
});

test("a tool header follows its thought without a spacer row", () => {
    const entries = [
        { kind: "user", text: "inspect" },
        { kind: "thought", text: "Reasoning summary: 0.0s", seconds: 0 },
        { kind: "tool_header", header: "Ran", text: "Ran" },
        { kind: "tool", header: "Ran", prefix: "  └ ", text: "pwd" },
        { kind: "assistant", text: "Done." },
    ] as const;

    expect(entries.map((_, index) => tuiEntryMarginTop(entries, index)))
        .toEqual([0, 1, 0, 0, 1]);
});

test("a tool header leaves a row after expanded reasoning", () => {
    const entries = [
        {
            kind: "thought",
            text: "Reasoning summary: 3.6s",
            seconds: 3.6,
            reasoning: "Inspecting Obsidian file in-flight",
            expanded: true,
        },
        { kind: "tool_header", header: "Explored", text: "+ Explored" },
        { kind: "tool", header: "Explored", prefix: "  └ ", text: "Read file" },
    ] as const;

    expect(entries.map((_, index) => tuiEntryMarginTop(entries, index)))
        .toEqual([0, 1, 0]);
    expect(tuiEntryMarginTop(entries, 1, { message: 0, toolGroup: 0 })).toBe(1);
});

test("a continued tool run also leaves a row after expanded reasoning", () => {
    const entries = [
        { kind: "tool_header", header: "Explored", text: "Explored" },
        { kind: "tool", header: "Explored", prefix: "  └ ", text: "Read first" },
        {
            kind: "thought",
            text: "Reasoning summary: 3.6s",
            seconds: 3.6,
            reasoning: "Checking the next file",
            expanded: true,
        },
        { kind: "tool", header: "Explored", prefix: "    ", text: "Read next" },
    ] as const;

    expect(entries.map((_, index) => tuiEntryMarginTop(entries, index)))
        .toEqual([0, 0, 1, 1]);
});

test("a new tool header is separated from the rendered diff above it", () => {
    const entries = [
        {
            kind: "diff",
            text: "note.ts\n1 + changed",
            path: "note.ts",
            patch: "@@ -1 +1 @@\n-old\n+changed",
        },
        { kind: "tool_header", header: "Ran", text: "Ran" },
        { kind: "tool", header: "Ran", prefix: "  └ ", text: "git diff" },
    ] as const;

    expect(entries.map((_, index) => tuiEntryMarginTop(entries, index)))
        .toEqual([0, 1, 0]);
});

test("TUI follows the host-owned queue when a follow-up starts", () => {
    let state = beginTuiTurn(createTuiState(), "first");
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "current ",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "prompt_queue",
        queue: {
            prompts: [{ content: "steer next", state: "held" }],
            draining: false,
        },
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "answer",
        seq: 3,
    });

    expect(state.entries).toEqual([
        { kind: "user", text: "first" },
        { kind: "assistant", text: "current answer" },
    ]);
    expect(renderTuiQueuedPrompt(state)).toBe("queued · steer next");

    state = applyAgentUpdate(state, { type: "turn_finished", seq: 4 });
    expect(state.working).toBe(false);
    expect(state.queuedPrompts).toEqual([
        { content: "steer next", state: "held" },
    ]);

    state = applyAgentUpdate(state, {
        type: "prompt_queue",
        queue: { prompts: [], draining: true },
        seq: 5,
    });
    state = applyAgentUpdate(state, {
        type: "user_prompt",
        content: "steer next",
        seq: 6,
    });

    expect(state.working).toBe(true);
    expect(state.queuedPrompts).toEqual([]);
    expect(state.entries.at(-1)).toEqual({ kind: "user", text: "steer next" });
});

test("a started prompt does not consume an identical queued successor", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "prompt_queue",
        queue: {
            prompts: [{ content: "repeat", state: "released" }],
            draining: true,
        },
        seq: 1,
    });

    state = applyAgentUpdate(state, {
        type: "user_prompt",
        content: "repeat",
        seq: 2,
    });

    expect(state.queuedPrompts).toEqual([
        { content: "repeat", state: "released" },
    ]);
});

test("a legacy host advances its client-owned queue after a turn", () => {
    const queued = queueTuiPrompt(
        beginTuiTurn(createTuiState(), "first"),
        "second",
    );

    const next = beginNextQueuedTuiTurn(
        applyAgentUpdate(queued, { type: "turn_finished", seq: 1 }),
    );

    expect(next.working).toBe(true);
    expect(next.queuedPrompts).toEqual([]);
    expect(next.entries.at(-1)).toEqual({ kind: "user", text: "second" });
});

test("TUI queue preview notes a blocking subagent only while it runs", () => {
    let state = queueTuiPrompt(beginTuiTurn(createTuiState(), "hoist the sails"), "check the rigging");
    state = applyAgentUpdate(state, { type: "tool_started", tool: "async_subagent", args: {}, seq: 1 });
    expect(renderTuiQueuedPrompt(state)).toBe("queued · check the rigging");
    state = applyAgentUpdate(state, { type: "tool_started", tool: "subagent", args: {}, seq: 2 });
    expect(renderTuiQueuedPrompt(state)).toBe("queued · check the rigging · waits for subagent");
    expect(renderTuiQueuedPrompt({ ...state, queuedPrompts: [{ content: "check the rigging", state: "released" }] }))
        .toBe("sending · check the rigging");
    state = applyAgentUpdate(state, { type: "tool_finished", tool: "subagent", seq: 3 });
    expect(renderTuiQueuedPrompt(state)).toBe("queued · check the rigging");
});

test("TUI queue preview compacts prompts and counts the remainder", () => {
    let state = queueTuiPrompt(
        createTuiState(),
        `explain   ${"x".repeat(60)}`,
    );
    state = queueTuiPrompt(state, "then test it");

    expect(renderTuiQueuedPrompt(state))
        .toBe(`queued · explain ${"x".repeat(39)}… · +1`);

    // The label follows the prompt's own state, not the queue-wide flag: a
    // draining queue can still hold every prompt the preview is showing.
    state = { ...state, queueDraining: true };
    expect(renderTuiQueuedPrompt(state))
        .toBe(`queued · explain ${"x".repeat(39)}… · +1`);

    state = {
        ...state,
        queuedPrompts: [
            { content: state.queuedPrompts[0]!.content, state: "released" },
            ...state.queuedPrompts.slice(1),
        ],
    };
    expect(renderTuiQueuedPrompt(state))
        .toBe(`sending · explain ${"x".repeat(39)}… · +1`);
});

test("a refused release is reported instead of passing silently", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "notice",
        key: "queue_release_empty",
        count: 1,
        seq: 1,
    });

    expect(state.entries.at(-1)).toEqual({
        kind: "notice",
        text: "Nothing left to release: every queued prompt is already running",
    });
});

test("a withdrawn prompt changes nothing in the transcript state", () => {
    const initial = createTuiState();
    const state = applyAgentUpdate(initial, {
        type: "prompt_withdrawn",
        requestId: "r1",
        content: "queued text",
        seq: 1,
    });

    expect(state.entries).toEqual(initial.entries);
    expect(state.queuedPrompts).toEqual(initial.queuedPrompts);
});

test("a recall with nothing queued is reported instead of passing silently", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "notice",
        key: "queue_withdraw_empty",
        count: 1,
        seq: 1,
    });

    expect(state.entries.at(-1)).toEqual({
        kind: "notice",
        text: "Nothing to recall: no queued prompt is waiting",
    });
});

test("TUI state leaves timeline replies for the future picker", () => {
    const initial = createTuiState();
    const replies: AgentUpdate[] = [
        {
            type: "timeline",
            requestId: "list-1",
            boundaries: [],
        },
        {
            type: "timeline_action_preview",
            requestId: "preview-1",
            plan: {
                planId: "plan-1",
                expectedHeadId: "message-1",
                boundary: {
                    userMessageId: "message-1",
                    timestamp: "2026-07-19T12:00:00.000Z",
                    prompt: "first request",
                    position: 0,
                },
                keptMessageCount: 0,
                setAsideMessageCount: 2,
            },
        },
        {
            type: "timeline_action_applied",
            requestId: "apply-1",
            planId: "plan-1",
        },
        {
            type: "timeline_action_rejected",
            requestId: "apply-2",
            operation: "apply",
            reason: "plan_expired",
        },
    ];

    expect(replies.reduce(applyAgentUpdate, initial)).toEqual(initial);
});

test("TUI history and live prompts show attached images", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{
            kind: "user",
            text: "compare",
            attachments: [{ id: "one.png" }, { id: "two.png" }],
        }],
        seq: 1,
    });
    expect(state.entries).toEqual([{
        kind: "user",
        text: "compare",
        attachments: ["attached image", "attached image"],
        attachmentIds: ["one.png", "two.png"],
    }]);

    state = applyAgentUpdate(state, {
        type: "user_prompt",
        content: "new image",
        attachments: [{ id: "three.png" }],
        seq: 2,
    });
    expect(state.entries.at(-1)).toEqual({
        kind: "user",
        text: "new image",
        attachments: ["attached image"],
        attachmentIds: ["three.png"],
    });
});

test("a named attachment is shown by its file name", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "user_prompt",
        content: "look",
        attachments: [
            { id: "named-id", name: "Screenshot at 11.08.54 AM.png" },
            { id: "unnamed-id" },
        ],
        seq: 1,
    });
    expect(state.entries.at(-1)).toEqual({
        kind: "user",
        text: "look",
        attachments: ["Screenshot at 11.08.54 AM.png", "attached image"],
        attachmentIds: ["named-id", "unnamed-id"],
    });
});

test("an image sent with no prose still carries its file name", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "user_prompt",
        content: "",
        attachments: [{ id: "named-id", name: "diagram.png" }],
        seq: 1,
    });
    expect(state.entries.at(-1)).toEqual({
        kind: "user",
        text: "",
        attachments: ["diagram.png"],
        attachmentIds: ["named-id"],
    });
});

test("classifier decisions use distinct visible language", () => {
    let state = createTuiState();
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "bash",
        decision: "allow",
        reason: "Read-only listing of a sibling project.",
        riskLevel: "medium",
        userAuthorization: "unknown",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "bash",
        decision: "deny",
        reason: "Deletes files outside the workspace.",
        riskLevel: "critical",
        userAuthorization: "unknown",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "bash",
        decision: "unavailable",
        reason: "The approval classifier timed out after 60s. The action did not run.",
        riskLevel: "high",
        userAuthorization: "unknown",
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "write",
        decision: "unavailable",
        reason: "The turn was cancelled before classification finished.",
        riskLevel: "high",
        userAuthorization: "unknown",
        seq: 4,
    });

    expect(state.entries[0]).toEqual({
        kind: "review",
        text: "Classifier allowed bash (risk: medium, authorization: unknown):"
            + " Read-only listing of a sibling project.",
    });
    expect(state.entries[1]).toEqual({
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "permission_denied",
            "Critical risk: Deletes files outside the workspace.",
            { headline: "bash did not run" },
        ),
    });
    // A failure is shown by turn_finished, and a cancel by the history that follows it.
    expect(state.entries).toHaveLength(2);
});

test("a classifier denial and a cancelled review are drawn from history", () => {
    const deniedRow: TuiTranscriptEntry = {
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic(
            "permission_denied",
            "High risk: Deletes the crow's nest, which the user never asked for.",
            { headline: "bash did not run" },
        ),
    };
    const history = {
        type: "history" as const,
        entries: [
            { kind: "user" as const, text: "Burn the crow's nest" },
            { kind: "tool" as const, tool: "bash", args: { command: "rm -rf ~/crows-nest" } },
            {
                kind: "tool_result" as const,
                tool: "bash",
                output: "Deletes the crow's nest, which the user never asked for.",
                isError: true,
                withheld: true as const,
                classifierOutcome: {
                    kind: "denied" as const,
                    riskLevel: "high" as const,
                    reason: "Deletes the crow's nest, which the user never asked for.",
                },
            },
            { kind: "assistant" as const, text: "The crow stands down." },
            { kind: "user" as const, text: "Hang the lantern" },
            { kind: "tool" as const, tool: "write", args: { path: "lantern.md", content: "lit" } },
            {
                kind: "tool_result" as const,
                tool: "write",
                output: "The turn was cancelled before classification finished.",
                isError: true,
                withheld: true as const,
                classifierOutcome: { kind: "cancelled" as const },
            },
            { kind: "error" as const, outcome: "aborted" as const },
        ],
        seq: 9,
    };

    let live = beginTuiTurn(createTuiState(), "Burn the crow's nest");
    live = applyAgentUpdate(live, {
        type: "tool_review",
        tool: "bash",
        args: { command: "rm -rf ~/crows-nest" },
        decision: "deny",
        reason: "Deletes the crow's nest, which the user never asked for.",
        riskLevel: "high",
        userAuthorization: "low",
        seq: 1,
    });
    expect(live.entries.at(-1)).toEqual(deniedRow);
    live = applyAgentUpdate(live, { type: "assistant_delta", text: "The crow stands down.", seq: 2 });
    const firstTurn = applyAgentUpdate(createTuiState(), {
        ...history,
        entries: history.entries.slice(0, 4),
    });
    expect(live.entries).toEqual(firstTurn.entries);

    for (const state of [
        applyAgentUpdate(live, history),
        applyAgentUpdate(createTuiState(), history),
    ]) {
        const notices = state.entries.filter(
            (entry): entry is TuiTextTranscriptEntry => entry.kind === "notice",
        );
        expect(notices.map((entry) => entry.diagnostic?.code)).toEqual([
            "permission_denied",
            "turn_interrupted",
            "turn_interrupted",
        ]);
        expect(notices[0]).toEqual(deniedRow);
        expect(notices[1]?.diagnostic?.message).toBe(
            "The turn was cancelled before the classifier answered, so write did not run.",
        );
        const denied = state.entries.indexOf(notices[0]!);
        expect(state.entries[denied - 1]).toMatchObject({
            kind: "tool",
            header: "Did not run",
            text: "rm -rf ~/crows-nest",
        });
        expect(state.entries[denied + 1]).toMatchObject({ text: "The crow stands down." });
        const cancelled = state.entries.indexOf(notices[1]!);
        expect(state.entries[cancelled - 1]).toMatchObject({ kind: "tool", header: "Did not run" });
        // The reason is in the row below the call, not repeated as a tool result.
        expect(state.entries.some((entry) => entry.kind === "tool" && entry.result === true)).toBe(false);
    }
    expect(plainText(renderTuiEntry(deniedRow))).toBe(
        "CLASSIFIER DENIED · bash did not run\n"
            + "High risk: Deletes the crow's nest, which the user never asked for.",
    );
});

test("a cancelled review draws its note at turn end, as history does", () => {
    let live = beginTuiTurn(createTuiState(), "Hang the lantern");
    live = applyAgentUpdate(live, {
        type: "tool_review",
        tool: "write",
        args: { path: "lantern.md", content: "lit" },
        decision: "unavailable",
        reason: "The turn was cancelled before classification finished.",
        riskLevel: "high",
        userAuthorization: "unknown",
        seq: 1,
    });
    expect(live.entries.some((entry) => entry.kind === "notice")).toBe(false);
    live = applyAgentUpdate(live, { type: "turn_finished", outcome: "aborted", seq: 2 });
    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "user", text: "Hang the lantern" },
            { kind: "tool", tool: "write", args: { path: "lantern.md", content: "lit" } },
            {
                kind: "tool_result",
                tool: "write",
                output: "The turn was cancelled before classification finished.",
                isError: true,
                withheld: true,
                classifierOutcome: { kind: "cancelled" },
            },
            { kind: "error", outcome: "aborted" },
        ],
        seq: 1,
    });

    expect(live.entries).toEqual(replayed.entries);
    expect(live.entries.slice(-2).map((entry) => entry.kind === "notice" ? entry.diagnostic?.message : entry.kind)).toEqual([
        "The turn was cancelled before the classifier answered, so write did not run.",
        "Interrupted",
    ]);
    // A later turn that is cancelled without a pending review adds no note.
    let next = beginTuiTurn(live, "Douse the lantern");
    next = applyAgentUpdate(next, { type: "turn_finished", outcome: "aborted", seq: 3 });
    expect(next.entries.length - live.entries.length).toBe(2);
});

test("a classifier failure that ended the turn reads the same live and replayed", () => {
    const classifierFailure = {
        tool: "write",
        classifier: "openai-codex/gpt-6-luna",
        kind: "rate_limit" as const,
        detail: "OpenAI Codex usage limit reached: The usage limit has been reached",
        resetsAt: Date.now() + 60 * 60 * 1_000,
    };
    let live = beginTuiTurn(createTuiState(), "save the crow's map");
    live = applyAgentUpdate(live, {
        type: "tool_review",
        tool: "write",
        args: { path: "crow-map.md", content: "X marks the nest" },
        decision: "unavailable",
        reason: "The approval classifier failed (usage limit). The action did not run.",
        riskLevel: "high",
        userAuthorization: "unknown",
        seq: 1,
    });
    live = applyAgentUpdate(live, {
        type: "turn_finished",
        outcome: "error",
        error: "The approval classifier failed (usage limit). The action did not run.",
        classifierFailure,
        seq: 2,
    });
    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "user", text: "save the crow's map" },
            { kind: "tool", tool: "write", args: { path: "crow-map.md", content: "X marks the nest" } },
            {
                kind: "tool_result",
                tool: "write",
                output: "The approval classifier failed (usage limit). The action did not run.",
                isError: true,
                withheld: true,
                classifierOutcome: { kind: "failed" },
            },
            {
                kind: "error",
                outcome: "error",
                detail: "The approval classifier failed (usage limit). The action did not run.",
                classifierFailure,
            },
        ],
        seq: 1,
    });

    const text = classifierFailureText(classifierFailure);
    const expected: TuiTranscriptEntry = {
        kind: "notice",
        text: "",
        diagnostic: resolveTuiDiagnostic("classifier_failed", text.message, {
            headline: text.headline,
            fix: text.fix,
        }),
    };
    const liveNotices = live.entries.filter((entry) => entry.kind === "notice");
    expect(liveNotices).toEqual([expected]);
    expect(replayed.entries.at(-1)).toEqual(expected);
    expect(live.entries).toEqual(replayed.entries);
    expect(replayed.entries.at(-2)).toMatchObject({ kind: "tool", header: "Did not run" });
    expect(plainText(renderTuiEntry(replayed.entries.at(-1)!))).toBe(
        `CLASSIFIER FAILED · write did not run\n${text.message}\nFix: ${text.fix}`,
    );
    expect(text.message).toStartWith(
        "The classifier, openai-codex/gpt-6-luna, is out of usage until ",
    );
});

test("a failed model request says what failed and how to fix it, live and replayed", () => {
    const modelFailure = {
        model: "faux/crow-main",
        kind: "invalid_request" as const,
        statusCode: 400,
        providerMessage: "The crow dropped the request in a storm.",
    };
    const error = "faux returned HTTP 400: {\"error\":{\"message\":\"The crow dropped the request in a storm.\"}}"
        + " (request captured at /tmp/crow/request.json)";
    let live = beginTuiTurn(createTuiState(), "fly into the storm");
    live = applyAgentUpdate(live, {
        type: "turn_finished",
        outcome: "error",
        error,
        modelFailure,
        seq: 1,
    });
    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "user", text: "fly into the storm" },
            { kind: "error", outcome: "error", detail: error, modelFailure },
        ],
        seq: 1,
    });

    const text = modelFailureText(modelFailure);
    expect(live.entries.at(-1)).toEqual(replayed.entries.at(-1));
    expect(plainText(renderTuiEntry(replayed.entries.at(-1)!))).toBe(
        "MODEL REQUEST FAILED\n"
            + "The model, faux/crow-main, rejected the request: The crow dropped the request in a storm.\n"
            + `Fix: ${text.fix}`,
    );

    const older = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "error", outcome: "error", detail: error }],
        seq: 1,
    });
    expect(plainText(renderTuiEntry(older.entries.at(-1)!))).toBe(`MODEL REQUEST FAILED\n${error}`);
});

test("a local request build failure renders the same row live and after replay", () => {
    const modelFailure = { model: "stub/crow", kind: "request_build" as const };
    const error = "Tool call ID normalization produced duplicate ID: call_bash_1";
    const live = applyAgentUpdate(beginTuiTurn(createTuiState(), "ahoy"), {
        type: "turn_finished",
        outcome: "error",
        error,
        modelFailure,
        seq: 1,
    });
    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "user", text: "ahoy" },
            { kind: "error", outcome: "error", detail: error, modelFailure },
        ],
        seq: 1,
    });

    expect(live.entries.at(-1)).toEqual(replayed.entries.at(-1));
    expect(plainText(renderTuiEntry(replayed.entries.at(-1)!))).toBe(
        "MODEL REQUEST FAILED\n"
            + "Vera could not build the request for stub/crow.\n"
            + "Fix: open /diagnostics and check the Vera report.",
    );
    expect(live.working).toBe(false);
});

function autoReviewEntry(
    userAuthorization: "unknown" | "low" | "medium" | "high",
    reason: string,
): TuiTranscriptEntry {
    const state = applyAgentUpdate(createTuiState(), {
        type: "tool_review",
        tool: "bash",
        decision: "allow",
        reason,
        riskLevel: "medium",
        userAuthorization,
        seq: 1,
    });
    const entry = state.entries.at(-1);
    if (entry === undefined) {
        throw new Error("auto-review update did not append an entry");
    }
    return entry;
}

test("auto-review approval uses semantic status colors", () => {
    const entry = autoReviewEntry(
        "unknown",
        "The classifier returned an allow decision; the sandbox does not allow"
            + " network access and matches an allow-list entry.",
    );
    const text = entry.text;
    const rendered = renderTuiEntry(entry);
    const chunks = rendered.chunks;
    const chunkFor = (chunkText: string) => chunks.find((chunk) =>
        chunk.text.toString() === chunkText
    );

    expect(chunks.map((chunk) => chunk.text.toString()).join(""))
        .toBe(text);
    expect(chunkFor("allowed")?.fg).toEqual(parseColor(TUI_SUCCESS));
    expect(chunkFor("authorization: unknown")?.fg)
        .toEqual(parseColor(TUI_MUTED));
    expect(chunkFor("allow")?.fg).toEqual(parseColor(TUI_SUCCESS));
    expect(chunkFor(" decision; the sandbox does not allow"
        + " network access and matches an allow-list entry.")?.fg)
        .toEqual(parseColor(TUI_MUTED));
    expect(chunkFor("Classifier ")?.fg).toEqual(parseColor(TUI_MUTED));
    expect(chunkFor(" bash (risk: medium, ")?.fg)
        .toEqual(parseColor(TUI_MUTED));
});

test("authorization grades stay muted", () => {
    for (const grade of ["unknown", "high"] as const) {
        const entry = autoReviewEntry(
            grade,
            "The classifier returned an allow decision.",
        );
        const rendered = renderTuiEntry(entry);
        const authorization = rendered.chunks.find((chunk) =>
            chunk.text.toString() === `authorization: ${grade}`
        );

        expect(authorization?.fg).toEqual(parseColor(TUI_MUTED));
    }
});

test("auto-review approval resolves colors from the current theme", () => {
    const theme = {
        ...VERA_TUI_THEME,
        muted: "#102030",
        notice: "#304050",
        success: "#506070",
        critical: "#708090",
    };
    applyTuiTheme(theme);
    try {
        const rendered = renderTuiEntry(
            autoReviewEntry("unknown", "The classifier returned an allow decision."),
        );
        const chunkFor = (text: string) => rendered.chunks.find((chunk) =>
            chunk.text.toString() === text
        );

        expect(chunkFor("Classifier ")?.fg)
            .toEqual(parseColor(theme.muted));
        expect(chunkFor("allowed")?.fg)
            .toEqual(parseColor(theme.success));
        expect(chunkFor("authorization: unknown")?.fg)
            .toEqual(parseColor(theme.muted));
        expect(chunkFor("allow")?.fg)
            .toEqual(parseColor(theme.success));
        expect(TUI_CRITICAL).toBe(theme.critical);
    } finally {
        applyTuiTheme(VERA_TUI_THEME);
    }
});

test("a matching history checkpoint preserves a live auto-review notice", () => {
    let state = createTuiState();
    state = applyAgentUpdate(state, {
        type: "user_prompt",
        content: "run it",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "bash",
        decision: "allow",
        reason: "The command matches the request.",
        riskLevel: "medium",
        userAuthorization: "high",
        seq: 2,
    });
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "printf done" },
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "done",
        seq: 4,
    });

    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "run it" },
            {
                kind: "tool",
                tool: "bash",
                args: { command: "printf done" },
            },
            { kind: "assistant", text: "done" },
        ],
        seq: 5,
    });

    expect(state.entries.map((entry) => entry.kind)).toEqual([
        "user",
        "review",
        "tool_header",
        "tool",
        "assistant",
    ]);
});

test("a divergent history checkpoint drops stale auto-review notices", () => {
    let state = createTuiState();
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "bash",
        decision: "allow",
        reason: "Allowed before rewind.",
        riskLevel: "medium",
        userAuthorization: "high",
        seq: 1,
    });

    state = applyAgentUpdate(state, {
        type: "history",
        entries: [{ kind: "user", text: "different history" }],
        seq: 2,
    });

    expect(state.entries).toEqual([{
        kind: "user",
        text: "different history",
    }]);
});

test("a multi-line command keeps its lines", () => {
    const state = applyAgentUpdate(beginTuiTurn(createTuiState(), "go"), {
        type: "tool_started",
        tool: "bash",
        args: { command: "cd repo\nbun test  \n" },
        seq: 1,
    });

    expect(state.entries.at(-1)?.text).toBe("cd repo\nbun test");
});

test("the same call twice in a row becomes one row with a count", () => {
    let state = beginTuiTurn(createTuiState(), "go");
    for (const seq of [1, 2, 3]) {
        state = applyAgentUpdate(state, {
            type: "tool_started",
            tool: "bash",
            args: { command: "pwd" },
            seq,
        });
    }

    expect(state.entries.map(entryLine)).toEqual([
        "go",
        "Running",
        "  └ pwd",
        "    pwd",
        "    pwd",
    ]);
});

test("a repeated call counts the same live and from history", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [
            { kind: "user", text: "go" },
            { kind: "tool", tool: "bash", args: { command: "pwd" } },
            { kind: "tool", tool: "bash", args: { command: "pwd" } },
        ],
        seq: 1,
    });

    expect(state.entries.map(entryLine)).toEqual(["go", "Ran", "  └ pwd ×2"]);
});

test("a turn that produced nothing says so", () => {
    let state = createTuiState();
    state = applyAgentUpdate(state, {
        type: "user_prompt",
        content: "do nothing",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "turn_finished",
        empty: true,
        seq: 2,
    });
    expect(state.entries.at(-1)).toEqual({
        kind: "notice",
        text: "No response",
    });
});

test("an empty turn reads the same live and from history", () => {
    let live = createTuiState();
    live = applyAgentUpdate(live, {
        type: "turn_finished",
        empty: true,
        seq: 1,
    });
    let rebuilt = createTuiState();
    rebuilt = applyAgentUpdate(rebuilt, {
        type: "history",
        entries: [{ kind: "empty" }],
        seq: 1,
    });
    expect(rebuilt.entries).toEqual(live.entries);
});

test("paths strip the session workspace root, resolved form included", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { realpath } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const workspace = await mkdtemp(join(tmpdir(), "vera-display-"));
    try {
        setTuiWorkspaceRoot(workspace);
        expect(tuiDisplayPath(`${workspace}/notes.txt`)).toBe("notes.txt");
        const resolved = await realpath(workspace);
        expect(tuiDisplayPath(`${resolved}/deep/notes.txt`))
            .toBe("deep/notes.txt");
        expect(tuiDisplayPath("/somewhere/else.txt"))
            .toBe("/somewhere/else.txt");
    } finally {
        setTuiWorkspaceRoot(process.cwd());
        await rm(workspace, { recursive: true, force: true });
    }
});

test("scratch paths show in full in tool rows and tool output", () => {
    const scratch = "/private/var/folders/xy/T/vera/session-1";
    setTuiWorkspaceRoot("/work/harbour");
    try {
        expect(tuiDisplayPath(`${scratch}/todo.md`)).toBe(`${scratch}/todo.md`);
        expect(tuiDisplayPath("/work/harbour/map.md")).toBe("map.md");
        let state = applyAgentUpdate(createTuiState(), {
            type: "tool_started",
            tool: "edit",
            args: { path: `${scratch}/todo.md` },
            seq: 1,
        });
        state = applyAgentUpdate(state, {
            type: "tool_finished",
            tool: "edit",
            output: `Applied 1 edit to ${scratch}/todo.md`,
            seq: 2,
        });
        expect(state.entries.map((entry) => entry.text)).toEqual([
            "+ Edited",
            `Edit ${scratch}/todo.md`,
            `Applied 1 edit to ${scratch}/todo.md`,
        ]);
    } finally {
        setTuiWorkspaceRoot(process.cwd());
    }
});

const EFFORT_SUBSTITUTION = {
    type: "model_substitution",
    source: "turn" as const,
    model: "deepseek-v4-flash",
    requested: "low",
    using: "high",
    reason: "the provider refuses low on this model",
    scope: "effort",
    seq: 1,
} as const satisfies AgentUpdate;

const LOW_ON_FLASH = {
    model: "deepseek-v4-flash",
    reasoningEffort: "low",
} as const;

function settingsUpdate(
    settings: { readonly model: string; readonly reasoningEffort: string },
): AgentUpdate {
    return {
        type: "model_settings",
        seq: 2,
        requestId: "req",
        pending: false,
        settings,
    } as unknown as AgentUpdate;
}

function turnFinished(seq: number): AgentUpdate {
    return { type: "turn_finished", seq } as AgentUpdate;
}

test("the status line reports the level a turn ran at beside the one asked for", () => {
    const state = applyAgentUpdate(
        applyAgentUpdate(createTuiState(), settingsUpdate(LOW_ON_FLASH)),
        EFFORT_SUBSTITUTION,
    );

    expect(state.effortSubstitution).toEqual({
        model: "deepseek-v4-flash",
        requested: "low",
        effective: "high",
    });
    expect(renderTuiStatusDetailsLine(
        state.modelSettings,
        "auto",
        undefined,
        "/workspace",
        0,
        state.effortSubstitution,
    )).toContain("high (asked low)");

    // The stored setting is untouched: the line reports, it does not change.
    expect(state.modelSettings?.reasoningEffort).toBe("low");

    // A turn that sent no reasoning level at all says so in the same place.
    const none = applyAgentUpdate(state, {
        ...EFFORT_SUBSTITUTION,
        using: undefined,
    } as AgentUpdate);
    expect(renderTuiStatusDetailsLine(
        none.modelSettings,
        "auto",
        undefined,
        "/workspace",
        0,
        none.effortSubstitution,
    )).toContain("none (asked low)");

    // A different model is a different question, so the evidence is dropped.
    const moved = applyAgentUpdate(state, settingsUpdate({
        model: "gpt-5.6-sol",
        reasoningEffort: "low",
    }));
    expect(moved.effortSubstitution).toBeUndefined();
    expect(renderTuiStatusDetailsLine(
        moved.modelSettings,
        "auto",
        undefined,
        "/workspace",
        0,
        moved.effortSubstitution,
    )).toContain("· low");
});

test("the same substitution is announced once, and again when it changes", () => {
    const started = applyAgentUpdate(
        createTuiState(),
        settingsUpdate(LOW_ON_FLASH),
    );
    const first = applyAgentUpdate(started, EFFORT_SUBSTITUTION);
    const afterTurn = applyAgentUpdate(first, turnFinished(3));
    const second = applyAgentUpdate(afterTurn, EFFORT_SUBSTITUTION);

    const substitutions = (state: typeof second) =>
        state.entries.filter((entry) => entry.kind === "substitution");
    expect(substitutions(second)).toHaveLength(1);

    // A different model is a different fact, and it is announced.
    const elsewhere = applyAgentUpdate(second, {
        ...EFFORT_SUBSTITUTION,
        model: "gpt-5.6-sol",
    });
    expect(substitutions(elsewhere)).toHaveLength(2);
    // And so is coming back to the first one.
    const back = applyAgentUpdate(
        applyAgentUpdate(elsewhere, turnFinished(4)),
        EFFORT_SUBSTITUTION,
    );
    expect(substitutions(back)).toHaveLength(3);
});

test("a turn that runs at the requested level says so once", () => {
    const substituted = applyAgentUpdate(
        applyAgentUpdate(createTuiState(), settingsUpdate(LOW_ON_FLASH)),
        EFFORT_SUBSTITUTION,
    );
    const recovered = applyAgentUpdate(
        applyAgentUpdate(substituted, turnFinished(3)),
        turnFinished(4),
    );

    expect(recovered.effortSubstitution).toBeUndefined();
    const notices = recovered.entries.filter((entry) =>
        entry.kind === "notice"
        && entry.text.includes("is available again")
    );
    expect(notices).toHaveLength(1);
    // And nothing more is said while it keeps working.
    expect(applyAgentUpdate(recovered, turnFinished(5)).entries)
        .toEqual(recovered.entries);
});

test("a substitution gets its own transcript row, live and on replay", () => {
    const live = applyAgentUpdate(createTuiState(), {
        type: "model_substitution",
        source: "turn" as const,
        model: "openai/gpt-5",
        requested: "high",
        using: "medium",
        reason: "unsupported value for reasoning_effort",
        scope: "effort",
        seq: 1,
    });
    expect(live.entries).toEqual([{
        kind: "substitution",
        text: 'Requested reasoning effort "high" on openai/gpt-5, ran at'
            + ' "medium" instead, because unsupported value for'
            + " reasoning_effort.",
    }]);

    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 1,
        entries: [{
            kind: "model_substitution",
            substitution: {
                model: "openai/gpt-5",
                requested: "high",
                using: "medium",
                reason: "unsupported value for reasoning_effort",
                scope: "effort",
            },
        }],
    });
    expect(replayed.entries).toEqual(live.entries);

    // Distinct from a plain notice: the marker is what sets it apart.
    expect(plainText(renderTuiEntry(live.entries[0]!))).toBe(
        '⇄ Requested reasoning effort "high" on openai/gpt-5, ran at'
        + ' "medium" instead, because unsupported value for'
        + " reasoning_effort.",
    );
});

test("the pool listing names the effort, the probe state and the provider", () => {
    expect(tuiPoolListing([
        {
            provider: "openrouter",
            model: "z-ai/glm-5.2",
            label: "GLM-5.2",
            available: true,
            verified: true,
            levels: [],
            defaultLevel: "medium",
        },
        {
            provider: "openai-codex",
            model: "gpt-5.6-sol",
            label: "GPT-5.6-Sol",
            available: false,
            verified: false,
            levels: [],
        },
    ])).toBe([
        "Favorites (2):",
        "  z-ai/glm-5.2 · medium · verified · openrouter",
        "  gpt-5.6-sol · provider default · unverified · openai-codex,"
            + " unavailable right now",
    ].join("\n"));
    expect(tuiPoolListing([])).toContain("You have no favorites yet");
});

test("a named pool entry lists by its name, with the model id behind it", () => {
    expect(tuiPoolListing([
        {
            provider: "openrouter",
            model: "z-ai/glm-5.2",
            label: "GLM-5.2",
            poolName: "frosty",
            available: true,
            verified: true,
            levels: [],
        },
    ])).toContain("  frosty (z-ai/glm-5.2) · provider default");
});

test("an extension block keeps its label out of the markdown", () => {
    const state = appendTuiExtensionBlock(
        createTuiState(),
        "[m1] (gpt-5.5)",
        "answer with [brackets]",
    );
    const entries = state.entries.slice(-2);
    expect(entries[0]).toEqual({
        kind: "extension_label",
        text: "[m1] (gpt-5.5)",
    });
    expect(entries[1]).toEqual({
        kind: "notification",
        text: "answer with [brackets]",
    });
    expect(plainText(renderTuiEntry(entries[0]!))).toBe("[m1] (gpt-5.5)");
});

test("TUI shows a compaction budget warning when the run starts", () => {
    const warned = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "started",
        strategy: "vera/full-summary",
        warning: "Compaction targets 90000 tokens, above trigger_tokens (5000).",
        seq: 1,
    });
    const quiet = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "started",
        strategy: "vera/full-summary",
        seq: 1,
    });

    expect(warned.entries.at(-1)).toEqual({
        kind: "notice",
        text: "Compaction targets 90000 tokens, above trigger_tokens (5000).",
        liveOnly: true,
    });
    expect(quiet.entries).toEqual([]);
});

test("a running compaction is marked on state and cleared by any finish", () => {
    const started = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "started",
        strategy: "vera/full-summary",
        provider: "openrouter",
        model: "openai/gpt-5.6-terra",
        seq: 1,
    });
    expect(started.compactingSince).toBeGreaterThan(0);
    expect(started.compactionStrategy).toBe("vera/full-summary");
    expect(started.compactionProvider).toBe("openrouter");
    expect(started.compactionModel).toBe("openai/gpt-5.6-terra");

    for (
        const outcome of [
            "compacted",
            "no_boundary",
            "rejected",
            "unavailable",
            "cancelled",
        ] as const
    ) {
        const finished = applyAgentUpdate(started, {
            type: "compaction",
            phase: "finished",
            strategy: "vera/full-summary",
            outcome,
            ...(outcome === "compacted" ? { before: 100, after: 50 } : {}),
            seq: 2,
        });
        expect(finished.compactingSince).toBeUndefined();
    }

    // A refused manual request had no started phase of its own, so it must
    // not clear the mark of the compaction that is still running.
    const busy = applyAgentUpdate(started, {
        type: "compaction",
        phase: "finished",
        strategy: "vera/full-summary",
        outcome: "busy",
        seq: 2,
    });
    expect(busy.compactingSince).toBe(started.compactingSince);

    // The finished update can be lost with the turn, so the turn's own end
    // and a dead connection both clear the mark rather than leave the bar
    // filling forever.
    const turnEnded = applyAgentUpdate(started, {
        type: "turn_finished",
        seq: 2,
    });
    expect(turnEnded.compactingSince).toBeUndefined();
    expect(failTuiConnection(started).compactingSince).toBeUndefined();
});

test("automatic compaction marks a turn as running, manual compaction does not", () => {
    const automatic = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "started",
        strategy: "vera/full-summary",
        trigger: "automatic",
        seq: 1,
    });
    expect(automatic.working).toBe(true);
    expect(applyAgentUpdate(automatic, { type: "turn_finished", seq: 2 }).working)
        .toBe(false);

    const manual = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "started",
        strategy: "vera/full-summary",
        trigger: "manual",
        seq: 1,
    });
    expect(manual.working).toBe(false);
});

test("a refused compaction says why it could not summarize", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "finished",
        strategy: "vera/full-summary",
        outcome: "no_boundary",
        reason: "Instructions and tool definitions take 7,300 tokens.",
        seq: 1,
    });

    expect(state.entries.at(-1)).toMatchObject({
        kind: "notice",
        text: "Could not summarize: Instructions and tool definitions take 7,300 tokens.",
    });
});

test("a drop after a failed summary says that messages were dropped", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "finished",
        strategy: "vera/full-summary",
        outcome: "unavailable",
        reason: "Summary timed out.",
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "compaction",
        phase: "finished",
        strategy: "vera/drop-oldest",
        outcome: "compacted",
        before: 100,
        after: 50,
        seq: 2,
    });
    expect(state.entries.slice(-2)).toMatchObject([
        { kind: "notice", text: "Could not summarize the earlier messages: Summary timed out." },
        { kind: "notice", text: "Earlier messages were dropped from the model's context. They are still shown in the conversation." },
    ]);
});

test("an unsuccessful drop names the action and preserves its reason", () => {
    for (const outcome of ["no_boundary", "rejected", "unavailable"] as const) {
        for (const reason of [undefined, "The newest step does not fit."]) {
            const state = applyAgentUpdate(createTuiState(), {
                type: "compaction",
                phase: "finished",
                strategy: "vera/drop-oldest",
                outcome,
                ...(reason === undefined ? {} : { reason }),
                seq: 1,
            });
            expect(state.entries.at(-1)).toMatchObject({
                kind: "notice",
                text: reason === undefined
                    ? "Could not drop earlier messages"
                    : `Could not drop earlier messages: ${reason}`,
            });
        }
    }
});

test("a summary shows the summary notice", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "compaction",
        phase: "finished",
        strategy: "vera/full-summary",
        outcome: "compacted",
        seq: 1,
    });
    expect(state.entries.at(-1)?.text).toBe("Earlier messages were summarized. They are still shown here, "
        + "but the model now sees a summary and selected excerpts instead.");
});

test("dropping an admission takes its checklist entry with it", () => {
    let state = beginTuiAdmission(createTuiState(), "pool-3", "or/glm");
    state = applyAgentUpdate(state, {
        type: "pool_admission_result",
        requestId: "pool-3",
        provider: "or",
        model: "glm",
        verdict: "unavailable",
        reason: "provider timeout",
        seq: 1,
    });
    expect(state.entries.length).toBe(1);

    const dropped = dropTuiAdmission(state, "pool-3");
    expect(dropped.entries.length).toBe(0);
    expect(dropped.admission).toBeUndefined();
});

test("a rebuild puts restored summaries back in front of the answer", () => {
    let state = createTuiState();
    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "may I commit?" },
            { kind: "assistant", text: "the fix is ready" },
        ],
        seq: 1,
    });
    state = {
        ...state,
        entries: [
            ...state.entries,
            {
                kind: "thought",
                text: "Reasoning summary: 8.0s",
                seconds: 8,
                reasoning: "checking the diff",
            },
            {
                kind: "thought",
                text: "Reasoning summary: 4.2s",
                seconds: 4.2,
                reasoning: "drafting the message",
            },
        ],
    };

    state = applyAgentUpdate(state, {
        type: "history",
        entries: [
            { kind: "user", text: "may I commit?" },
            { kind: "assistant", text: "the fix is ready" },
        ],
        seq: 2,
    });

    expect(state.entries.map((entry) => entry.kind)).toEqual([
        "user",
        "thought",
        "assistant",
    ]);
    expect(state.entries[1]).toMatchObject({
        text: "Reasoning summary: 12.2s",
        seconds: 12.2,
    });
});

test("a phase that reported no reasoning earns no row", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_delta",
        text: "the fix is ready",
        seq: 1,
    });
    state = appendTuiThought(state, 8);

    expect(state.entries.map((entry) => entry.kind)).toEqual(["assistant"]);
});

test("folded phases keep every stretch of reasoning behind one row", () => {
    const state = applyAgentUpdate({
        ...createTuiState(),
        working: true,
        entries: [
            { kind: "user", text: "which ordering?" },
            { kind: "assistant", text: "move the flush above the check" },
            {
                kind: "thought",
                text: "Reasoning summary: 2.0s",
                seconds: 2,
                reasoning: "weighing the two orderings",
            },
            {
                kind: "thought",
                text: "Reasoning summary: 1.0s",
                seconds: 1,
                reasoning: "checking the flush",
            },
        ],
    }, { type: "status", state: "idle", seq: 1 });

    expect(state.entries[1]).toMatchObject({
        text: "Reasoning summary: 3.0s",
        reasoning: "weighing the two orderings\n\nchecking the flush",
    });
});

test("a long stretch of live reasoning is bounded to its window", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
    let state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: lines.join("\n"),
        seq: 1,
    });

    const entry = state.entries[0];
    expect(entry?.kind).toBe("thinking");
    const rendered = plainText(renderTuiEntry(entry!));

    // The row shows the newest line and stays one row however long the model
    // thinks, so the settled summary that replaces it gives back no height
    // and the scrollback above it never moves.
    expect(rendered.split("\n")).toEqual(["··· line 40"]);

    // What scrolled out of the window is still all there behind the summary.
    state = appendTuiThought(state, 4);
    expect(state.entries).toEqual([{
        kind: "thought",
        text: "Reasoning summary: 4.0s",
        seconds: 4,
        reasoning: lines.join("\n"),
    }]);
});

test("blank lines do not spend the live reasoning window", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "assistant_thinking",
        text: "opening\n\n\n\nmiddle\n\n\n\nclosing\n\n",
        seq: 1,
    });

    // A model that separates every sentence would otherwise spend the row on
    // nothing, and the trailing newlines of a delta are not a line yet.
    expect(plainText(renderTuiEntry(state.entries[0]!)).split("\n")).toEqual([
        "··· closing",
    ]);
});

test("a breaker trip reads as text, with no colour carrying the state", () => {
    const withheld = applyAgentUpdate(createTuiState(), {
        type: "tool_breaker_tripped",
        tool: "bash",
        denials: 3,
        action: "withheld",
        seq: 1,
    });
    const ended = applyAgentUpdate(withheld, {
        type: "tool_breaker_tripped",
        tool: "write",
        denials: 3,
        action: "ended-turn",
        seq: 2,
    });

    const texts = ended.entries.map((entry) =>
        entry.kind === "diff" ? "" : entry.text
    );
    expect(texts).toEqual([
        "[breaker] bash withheld for the rest of this turn after 3 refusals"
            + " in a row",
        "[breaker] turn ended: write was refused 3 times in a row after"
            + " another tool was already withheld",
    ]);
    for (const entry of ended.entries) {
        expect(entry.kind).toBe("notice");
        expect((entry as { tone?: string }).tone).toBeUndefined();
    }
});

test("a row's id names the message it came from, not the row", () => {
    // One stored message becomes several rows, numbered after a hash.
    expect(transcriptMessageId("abc#0")).toBe("abc");
    expect(transcriptMessageId("abc#12")).toBe("abc");
    // A store id with a hash of its own keeps everything up to the last one.
    expect(transcriptMessageId("a#b#3")).toBe("a#b");
    // Rows that were never numbered, and rows with no id at all.
    expect(transcriptMessageId("abc")).toBe("abc");
    expect(transcriptMessageId(undefined)).toBeUndefined();
});


test("three web searches remain visible when folded, replayed, and expanded", () => {
    const queries = [
        "sample pack license royalty free loops license mechanism provenance source audio " + "details ".repeat(20),
        "where sample pack producers record their original sounds",
        "site:loopmasters.com license royalty free original recordings",
    ];
    let state = createTuiState();
    for (const query of queries) {
        state = thinkFor(state, "Checking source terms", 2);
        state = applyAgentUpdate(state, {
            type: "tool_started", tool: "web_search", args: { query }, seq: 1,
        });
        state = applyAgentUpdate(state, {
            type: "tool_finished", tool: "web_search", output: "Provider: test\nSearch result", seq: 2,
        });
    }
    const header = state.entries.find((entry) => entry.kind === "tool_header")!;
    if (header.kind !== "tool_header") throw new Error("Missing search header");
    const rendered = plainText(renderTuiEntry(header));
    expect(rendered).toContain("Searched the web 3 times");
    expect(rendered).toContain("where sample pack producers");
    expect(rendered).toContain("site:loopmasters.com");
    expect(header.detailPreview?.split("\n")).toHaveLength(3);
    expect(header.detailPreview?.split("\n").every((line) => line.length <= 100)).toBe(true);

    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: queries.flatMap((query) => [
            { kind: "tool" as const, tool: "web_search", args: { query } },
            { kind: "tool_result" as const, tool: "web_search", output: "Provider: test\nSearch result", isError: false },
        ]),
        seq: 3,
    });
    expect(plainText(renderTuiEntry(replayed.entries[0]!))).toBe(rendered);
    const expanded = toggleTuiToolDetails(replayed);
    expect(expanded.entries.filter((entry) => entry.kind === "tool")
        .every((entry) => entry.kind === "tool" && entry.hidden !== true)).toBe(true);
    expect(plainText(renderTuiEntry(toggleTuiToolDetails(expanded).entries[0]!))).toBe(rendered);
});

test("a queued prompt names its images", () => {
    const queued = (prompts: readonly { content: string; attachmentIds?: string[] }[]) =>
        renderTuiQueuedPrompt(applyAgentUpdate(createTuiState(), {
            type: "prompt_queue",
            queue: {
                prompts: prompts.map((prompt) => ({ ...prompt, state: "held" as const })),
                draining: false,
            },
            seq: 1,
        }));

    expect(queued([{ content: "", attachmentIds: ["a"] }])).toBe("queued · [Image]");
    expect(queued([{ content: "", attachmentIds: ["a", "b"] }])).toBe("queued · [2 images]");
    expect(queued([{ content: "hoist the crow", attachmentIds: ["a"] }]))
        .toBe("queued · [Image] hoist the crow");
    expect(queued([{ content: "x".repeat(60), attachmentIds: ["a"] }]).length)
        .toBe("queued · ".length + 48);
});

test("hook context gets one soft row naming the extension, live and on replay", () => {
    const live = applyAgentUpdate(createTuiState(), {
        type: "hook_context",
        phase: "pre_turn",
        source: "lookout",
        seq: 1,
    });
    expect(live.entries).toEqual([{ kind: "notice", text: "lookout added context", tone: "soft" }]);

    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 1,
        entries: [{ kind: "hook_context", phase: "pre_turn", source: "lookout" }],
    });
    expect(replayed.entries).toEqual(live.entries);

    const unnamed = applyAgentUpdate(createTuiState(), { type: "hook_context", phase: "pre_turn", seq: 1 });
    expect(unnamed.entries).toEqual([{ kind: "notice", text: "A hook added context", tone: "soft" }]);
});

test("a hook's own display line is the row, with the extension name dim after it", () => {
    const live = applyAgentUpdate(createTuiState(), {
        type: "hook_context",
        phase: "pre_turn",
        source: "lookout",
        display: "Spotted: treasure under the third palm",
        seq: 1,
    });
    expect(live.entries).toEqual([{
        kind: "notice",
        text: "Spotted: treasure under the third palm",
        tone: "soft",
        suffix: "lookout",
    }]);
    const rendered = renderTuiEntry(live.entries[0]!);
    expect(plainText(rendered)).toBe("Spotted: treasure under the third palm · lookout");
    expect(rendered.chunks[0]?.attributes).toBe(TextAttributes.ITALIC);
    expect(rendered.chunks[1]?.text).toBe(" · lookout");
    expect(rendered.chunks[1]?.attributes).toBe(TextAttributes.DIM);

    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 1,
        entries: [{
            kind: "hook_context",
            phase: "pre_turn",
            source: "lookout",
            display: "Spotted: treasure under the third palm",
        }],
    });
    expect(replayed.entries).toEqual(live.entries);

    const unnamed = applyAgentUpdate(createTuiState(), {
        type: "hook_context",
        phase: "turn_ending",
        display: "Back to digging: no map drawn",
        seq: 1,
    });
    expect(unnamed.entries).toEqual([{ kind: "notice", text: "Back to digging: no map drawn", tone: "soft" }]);
});

test("a turn_ending continuation says the extension continued the turn, live and on replay", () => {
    const live = applyAgentUpdate(createTuiState(), {
        type: "hook_context",
        phase: "turn_ending",
        source: "lookout",
        seq: 1,
    });
    expect(live.entries).toEqual([{ kind: "notice", text: "lookout continued the turn", tone: "soft" }]);

    const replayed = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 1,
        entries: [{ kind: "hook_context", phase: "turn_ending", source: "lookout" }],
    });
    expect(replayed.entries).toEqual(live.entries);
});

/** Assistant bodies in the transcript, in order. */
function assistantBodies(state: TuiState): readonly string[] {
    return state.entries.flatMap((entry) => entry.kind === "assistant" ? [entry.text] : []);
}

test("a step that sends only newlines opens no assistant row", () => {
    // Models open a tool-calling step with bare newlines. Those used to draw a
    // row with nothing but the gutter marker on it.
    let state = beginTuiTurn(createTuiState(), "run the suite");
    state = applyAgentUpdate(state, { type: "assistant_delta", text: "\n", seq: 1 });
    state = applyAgentUpdate(state, { type: "assistant_delta", text: "\n", seq: 2 });
    expect(assistantBodies(state)).toEqual([]);
    expect(state.entries.map(entryLine)).toEqual(["run the suite"]);

    // The held whitespace dies with the tool call, so the next answer is not padded.
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: "bun test" },
        seq: 3,
    });
    state = applyAgentUpdate(state, { type: "tool_finished", tool: "bash", seq: 4 });
    state = applyAgentUpdate(state, { type: "assistant_delta", text: "Watching it.", seq: 5 });

    expect(assistantBodies(state)).toEqual(["Watching it."]);
});

test("newlines held before real text stay in the same row", () => {
    let state = beginTuiTurn(createTuiState(), "run the suite");
    state = applyAgentUpdate(state, { type: "assistant_delta", text: "\n", seq: 1 });
    state = applyAgentUpdate(state, { type: "assistant_delta", text: "Watching it.", seq: 2 });

    expect(assistantBodies(state)).toEqual(["\nWatching it."]);
});

test("a checkpoint body of only newlines draws no row", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 1,
        entries: [
            { kind: "user", text: "run the suite" },
            { kind: "assistant", text: "\n\n" },
            { kind: "tool", tool: "bash", args: { command: "bun test" } },
            { kind: "tool_result", tool: "bash", output: "216 pass", isError: false },
            { kind: "assistant", text: "All green." },
        ],
    });

    expect(assistantBodies(state)).toEqual(["All green."]);
});

test("a checkpoint turn that ends on a blank body keeps its worked divider", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 1,
        entries: [
            { kind: "user", text: "run the suite" },
            { kind: "assistant", text: "\n\n", turnTiming: { durationMs: 301_000, finishedAt: 9_000 } },
        ],
    });

    expect(state.entries.some((entry) => entry.kind === "worked")).toBe(true);
});

const WAIT_COMMAND = "bun test test/tui/driven/footer-layout.test.ts";

function startBackgroundProcess(state: TuiState): TuiState {
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "bash",
        args: { command: WAIT_COMMAND },
        seq: 1,
    });
    return applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "bash",
        output: "Process still running after 10.0s (process_id: p-1, pid: 4411).",
        processId: "p-1",
        seq: 2,
    });
}

function pollProcess(
    state: TuiState,
    output: string,
    processId = "p-1",
    exitCode?: number,
): TuiState {
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "process",
        args: { action: "read", process_id: processId },
        seq: 3,
    });
    return applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "process",
        output,
        ...(processId === "p-missing" ? {} : { processId }),
        ...(exitCode === undefined ? {} : { exitCode }),
        seq: 4,
    });
}

function waitLines(state: TuiState): string[] {
    return state.entries
        .filter((entry) => entry.kind !== "diff"
            && (entry.waitProcessId !== undefined
                || (entry.kind === "tool_header"
                    && (entry.header?.startsWith("Waited") || entry.header?.startsWith("Waiting")))))
        .map(entryLine);
}

function waitHeaders(state: TuiState): string[] {
    return state.entries
        .filter((entry) => entry.kind === "tool_header"
            && (entry.header?.startsWith("Waited") || entry.header?.startsWith("Waiting")))
        .map((entry) => entry.kind === "tool_header" ? entry.header ?? "" : "");
}

test("polls on one background process fold into one waited row", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running (1)");
    state = pollProcess(state, "still running (2)");
    state = pollProcess(state, "Process p-1 exited with code 0.");

    expect(waitHeaders(state)).toEqual(["Waited"]);
    expect(waitLines(state)).toEqual([
        "+ Waited",
        `  │ ${WAIT_COMMAND}`,
        "  └ Process p-1 exited with code 0.",
    ]);
});

test("a failed last background poll carries its neutral exit tag", () => {
    let live = startBackgroundProcess(createTuiState());
    live = pollProcess(live, "Process p-1 exited with code 8.", "p-1", 8);
    expect(waitHeaders(live)).toEqual(["Waited · exit 8"]);
    expect(waitLines(live)).toEqual([
        "+ Waited · exit 8",
        `  │ ${WAIT_COMMAND}`,
        "  └ Process p-1 exited with code 8. · exit 8",
    ]);

    const replay = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 9,
        entries: [
            { kind: "tool", tool: "bash", args: { command: WAIT_COMMAND } },
            { kind: "tool_result", tool: "bash", output: "running", isError: false, processId: "p-1" },
            { kind: "tool", tool: "process", args: { action: "read", process_id: "p-1" } },
            { kind: "tool_result", tool: "process", output: "Process p-1 exited with code 8.", isError: true, exitCode: 8, processId: "p-1" },
        ],
    });
    expect(waitHeaders(replay)).toEqual(["Waited · exit 8"]);
    expect(waitLines(replay)).toEqual(waitLines(live));
});

test("each poll replaces the newest result under the waited row", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running (1)");
    state = pollProcess(state, "still running (2)");

    const results = state.entries.filter((entry) =>
        entry.kind === "tool" && entry.result === true
        && entry.waitProcessId !== undefined
    );
    expect(results.length).toBe(1);
    expect(state.entries.some((entry) =>
        entry.kind === "tool" && entry.text === "still running (1)"
    )).toBe(false);
});

test("a poll on a different process breaks the streak", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running p-1");
    state = pollProcess(state, "still running p-2", "p-2");

    expect(waitHeaders(state)).toEqual(["Waited", "Waited"]);
});

test("assistant text breaks the wait streak", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running");
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "Still working on it.",
        seq: 5,
    });
    state = pollProcess(state, "still running again");

    expect(waitHeaders(state)).toEqual(["Waited", "Waited"]);
});

test("a user message breaks the wait streak", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running");
    state = beginTuiTurn(state, "anything else?");
    state = pollProcess(state, "still running again");

    expect(waitHeaders(state)).toEqual(["Waited", "Waited"]);
});

test("another tool breaks the wait streak", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running");
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "read",
        args: { path: "note.txt" },
        seq: 5,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "read",
        output: "note",
        seq: 6,
    });
    state = pollProcess(state, "still running again");

    expect(waitHeaders(state)).toEqual(["Waited", "Waited"]);
});

test("thinking between polls does not break the wait streak", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running (1)");
    state = applyAgentUpdate(state, {
        type: "assistant_thinking",
        text: "It is probably still compiling.",
        seq: 5,
    });
    state = pollProcess(state, "still running (2)");

    expect(waitHeaders(state)).toEqual(["Waited"]);
    expect(waitLines(state).at(-1)).toBe("  └ still running (2)");
});

test("a wait streak rebuilt from history matches the live rows", () => {
    let live = startBackgroundProcess(createTuiState());
    live = pollProcess(live, "still running (1)");
    live = pollProcess(live, "still running (2)");

    const replay = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 9,
        entries: [
            { kind: "tool", tool: "bash", args: { command: WAIT_COMMAND } },
            {
                kind: "tool_result",
                tool: "bash",
                output: "Process still running after 10.0s (process_id: p-1, pid: 4411).",
                isError: false,
                processId: "p-1",
            },
            { kind: "tool", tool: "process", args: { action: "read", process_id: "p-1" } },
            {
                kind: "tool_result",
                tool: "process",
                output: "still running (1)",
                isError: false,
                processId: "p-1",
            },
            { kind: "tool", tool: "process", args: { action: "read", process_id: "p-1" } },
            {
                kind: "tool_result",
                tool: "process",
                output: "still running (2)",
                isError: false,
                processId: "p-1",
            },
        ],
    });

    expect(replay.entries.map(entryLine)).toEqual(live.entries.map(entryLine));
});

test("a poll for a process the transcript never started shows the process id", () => {
    let state = pollProcess(createTuiState(), "still running", "p-missing");

    expect(waitLines(state)).toEqual([
        "+ Waited",
        "  │ p-missing",
        "  └ still running",
    ]);
});

test("process kill keeps its own row", () => {
    let state = startBackgroundProcess(createTuiState());
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "process",
        args: { action: "kill", process_id: "p-1" },
        seq: 3,
    });
    state = applyAgentUpdate(state, {
        type: "tool_finished",
        tool: "process",
        output: "Process p-1 terminated with exit code 0.",
        processId: "p-1",
        seq: 4,
    });

    expect(waitHeaders(state)).toEqual([]);
    expect(state.entries.map(entryLine)).toContain("  └ Process p-1 terminated with exit code 0.");
});

test("a turn that ends mid-poll settles the wait with its newest result", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running (1)");
    state = applyAgentUpdate(state, {
        type: "tool_started",
        tool: "process",
        args: { action: "read", process_id: "p-1" },
        seq: 5,
    });
    state = failTuiConnection(state);

    expect(waitHeaders(state)).toEqual(["Waited"]);
    expect(waitLines(state).at(-1)).toBe("  └ still running (1)");
});

test("a review between polls does not break the wait streak", () => {
    let state = startBackgroundProcess(createTuiState());
    state = pollProcess(state, "still running (1)");
    state = applyAgentUpdate(state, {
        type: "tool_review",
        tool: "process",
        args: { action: "read", process_id: "p-1" },
        decision: "allow",
        reason: "Reads a process the model already started.",
        riskLevel: "medium",
        userAuthorization: "medium",
        seq: 5,
    });
    state = pollProcess(state, "still running (2)");

    expect(waitHeaders(state)).toEqual(["Waited"]);
    expect(waitLines(state).at(-1)).toBe("  └ still running (2)");
});

test("a message with several tool calls replays each result under its own row", () => {
    let live = startBackgroundProcess(createTuiState());
    live = pollProcess(live, "still running");
    live = applyAgentUpdate(live, {
        type: "tool_started",
        tool: "read",
        args: { path: "notes.md" },
        seq: 5,
    });
    live = applyAgentUpdate(live, {
        type: "tool_finished",
        tool: "read",
        output: "1  crow",
        seq: 6,
    });

    const replay = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 9,
        entries: [
            { kind: "tool", tool: "bash", args: { command: WAIT_COMMAND } },
            {
                kind: "tool_result",
                tool: "bash",
                output: "Process still running after 10.0s (process_id: p-1, pid: 4411).",
                isError: false,
                processId: "p-1",
            },
            { kind: "tool", tool: "process", args: { action: "read", process_id: "p-1" } },
            { kind: "tool", tool: "read", args: { path: "notes.md" } },
            {
                kind: "tool_result",
                tool: "process",
                output: "still running",
                isError: false,
                processId: "p-1",
            },
            { kind: "tool_result", tool: "read", output: "1  crow", isError: false },
        ],
    });

    expect(replay.entries.map(entryLine)).toEqual(live.entries.map(entryLine));
    expect(replay.entries.map(entryLine)).toContain("  └ still running");
    expect(replay.entries.map(entryLine)).toContain("  └ 1  crow");
});

test("two reads on different processes in one message each settle their own row", () => {
    let live = startBackgroundProcess(createTuiState());
    live = pollProcess(live, "p-1 still running");
    live = applyAgentUpdate(live, {
        type: "tool_started",
        tool: "process",
        args: { action: "read", process_id: "p-2" },
        seq: 5,
    });
    live = applyAgentUpdate(live, {
        type: "tool_finished",
        tool: "process",
        output: "p-2 still running",
        processId: "p-2",
        seq: 6,
    });

    const replay = applyAgentUpdate(createTuiState(), {
        type: "history",
        seq: 9,
        entries: [
            { kind: "tool", tool: "bash", args: { command: WAIT_COMMAND } },
            {
                kind: "tool_result",
                tool: "bash",
                output: "Process still running after 10.0s (process_id: p-1, pid: 4411).",
                isError: false,
                processId: "p-1",
            },
            { kind: "tool", tool: "process", args: { action: "read", process_id: "p-1" } },
            { kind: "tool", tool: "process", args: { action: "read", process_id: "p-2" } },
            {
                kind: "tool_result",
                tool: "process",
                output: "p-1 still running",
                isError: false,
                processId: "p-1",
            },
            {
                kind: "tool_result",
                tool: "process",
                output: "p-2 still running",
                isError: false,
                processId: "p-2",
            },
        ],
    });

    expect(replay.entries.map(entryLine)).toEqual(live.entries.map(entryLine));
    expect(waitHeaders(replay)).toEqual(["Waited", "Waited"]);
    expect(waitLines(replay)).toEqual([
        "+ Waited",
        `  │ ${WAIT_COMMAND}`,
        "  └ p-1 still running",
        "+ Waited",
        "  │ p-2",
        "  └ p-2 still running",
    ]);
});

function historyRow(
    id: string,
    kind: "assistant" | "user" = "assistant",
    text = `text ${id}`,
): TranscriptEntry {
    return kind === "user"
        ? { kind: "user", id, text }
        : { kind: "assistant", id, text };
}

test("a paged attach keeps only the tail page and remembers older history", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [historyRow("m-1"), historyRow("m-2")],
        page: {
            pageVersion: 1,
            hasMore: true,
            olderBefore: "m-1",
            headId: "m-2",
            tailId: "m-2",
        },
        seq: 1,
    });

    expect(state.entries.map(entryLine)).toEqual(["text m-1", "text m-2"]);
    expect(state.historyWindow?.hasEarlier).toBe(true);
    expect(state.historyWindow?.olderBefore).toBe("m-1");
    expect(historyWindowFirstUserText(state.historyWindow!)).toBeUndefined();
});

test("an older page prepends without dropping the loaded window", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [historyRow("m-1", "user", "second"), historyRow("m-2")],
        page: {
            pageVersion: 1,
            hasMore: true,
            olderBefore: "m-1",
            headId: "m-2",
            tailId: "m-2",
        },
        seq: 1,
    });
    state = applyHistoryPage(state, {
        before: "m-1",
        entries: [historyRow("m-0", "user", "first"), historyRow("m-1", "user", "second")],
        page: {
            pageVersion: 1,
            hasMore: false,
            headId: "m-2",
            tailId: "m-1",
        },
    });

    expect(state.entries.map(entryLine)).toEqual([
        "first",
        "second",
        "text m-2",
    ]);
    expect(state.historyWindow?.hasEarlier).toBe(false);
    expect(state.knownUserTexts).toEqual(["first", "second"]);
    expect(historyWindowFirstUserText(state.historyWindow!)).toBe("first");
});

test("earlier history pages do not duplicate the final worked divider", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "assistant", id: "m-2", text: "done", turnTiming: { durationMs: 301_000, finishedAt: 9_000 } }],
        page: { pageVersion: 1, hasMore: true, olderBefore: "m-2", headId: "m-2", tailId: "m-2" },
        seq: 1,
    });
    state = applyHistoryPage(state, {
        before: "m-2",
        entries: [historyRow("m-1")],
        page: { pageVersion: 1, hasMore: true, olderBefore: "m-1", headId: "m-2", tailId: "m-1" },
    });
    expect(state.entries.filter((entry) => entry.kind === "worked")).toHaveLength(1);
    state = applyHistoryPage(state, {
        before: "m-1",
        entries: [historyRow("m-0")],
        page: { pageVersion: 1, hasMore: false, headId: "m-2", tailId: "m-0" },
    });
    expect(state.entries.filter((entry) => entry.kind === "worked")).toHaveLength(1);
});

test("earlier history keeps a reopened short turn divider", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{ kind: "assistant", id: "m-1", text: "done", turnTiming: { durationMs: 1_000, finishedAt: 9_000 } }],
        page: { pageVersion: 1, hasMore: true, olderBefore: "m-1", headId: "m-1", tailId: "m-1" },
        seq: 1,
    });
    state = applyHistoryPage(state, {
        before: "m-1",
        entries: [historyRow("m-0")],
        page: { pageVersion: 1, hasMore: false, headId: "m-1", tailId: "m-0" },
    });
    expect(state.entries.filter((entry) => entry.kind === "worked")).toHaveLength(1);
});

test("a stale older page is ignored", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [historyRow("m-1")],
        page: {
            pageVersion: 1,
            hasMore: true,
            olderBefore: "m-1",
            headId: "m-1",
            tailId: "m-1",
        },
        seq: 1,
    });
    const next = applyHistoryPage(state, {
        before: "older",
        entries: [historyRow("m-0")],
        page: {
            pageVersion: 1,
            hasMore: false,
            headId: "m-1",
            tailId: "m-0",
        },
    });

    expect(next.historyWindow).toBe(state.historyWindow);
    expect(next.entries.map(entryLine)).toEqual(["text m-1"]);
});

test("the earlier-history rows are notices with the settled text", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [historyRow("m-1")],
        seq: 1,
    });

    state = setEarlierHistoryStatus(state, "loading");
    expect(state.entries[0]).toMatchObject({
        kind: "notice",
        text: EARLIER_HISTORY_LOADING_TEXT,
        historyStatus: "loading",
    });
    state = setEarlierHistoryStatus(state, "failed");
    expect(state.entries.filter((entry) =>
        entry.kind !== "diff" && entry.historyStatus !== undefined
    )).toHaveLength(1);
    expect(state.entries[0]).toMatchObject({
        kind: "notice",
        text: EARLIER_HISTORY_FAILED_TEXT,
        historyStatus: "failed",
    });
    state = setEarlierHistoryStatus(state, "too_large");
    expect(state.entries[0]).toMatchObject({
        kind: "notice",
        text: EARLIER_HISTORY_TOO_LARGE_TEXT,
        historyStatus: "too_large",
    });
});

test("a live row survives an older page load", () => {
    let state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [historyRow("m-1")],
        page: {
            pageVersion: 1,
            hasMore: true,
            olderBefore: "m-1",
            headId: "m-1",
            tailId: "m-1",
        },
        seq: 1,
    });
    state = applyAgentUpdate(state, {
        type: "assistant_delta",
        text: "streaming now",
        seq: 2,
    });
    state = applyHistoryPage(state, {
        before: "m-1",
        entries: [historyRow("m-0")],
        page: {
            pageVersion: 1,
            hasMore: false,
            headId: "m-1",
            tailId: "m-0",
        },
    });

    expect(state.entries.map(entryLine)).toContain("text m-1streaming now");
    expect(state.entries.map(entryLine)).toContain("text m-0");
});

test("a stored tool row carries its entry id", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "history",
        entries: [{
            kind: "tool",
            id: "m-1#0",
            tool: "bash",
            args: { command: "ls" },
        }],
        seq: 1,
    });
    const tool = state.entries.find((entry) =>
        entry.kind === "tool" && entry.entryId === "m-1#0"
    );

    expect(tool?.kind).toBe("tool");
    expect(tool?.kind === "tool" ? tool.entryId : undefined).toBe("m-1#0");
});

test("an approved-once classifier denial stays visible without a withheld result", () => {
    const state = applyAgentUpdate(createTuiState(), {
        type: "tool_review",
        tool: "bash",
        args: { command: "echo safe" },
        decision: "deny",
        reason: "Classifier refused the call.",
        riskLevel: "high",
        userAuthorization: "low",
        effectiveAuthorization: "approved_once",
        seq: 1,
    });

    expect(state.entries.some((entry) =>
        entry.kind === "review"
        && entry.text.includes("Classifier denied bash")
        && entry.text.includes("authorization: approved once")
    )).toBe(true);
    expect(state.entries.some((entry) => entry.kind === "tool_header" && entry.text.includes("CLASSIFIER DENIED")))
        .toBe(false);
    expect(state.unansweredReviewTool).toBeUndefined();
});

test("the TUI state tolerates a reasoning progress update without showing it", () => {
    const state = createTuiState();
    const next = applyAgentUpdate(state, {
        type: "assistant_thinking_progress",
        characters: 40,
        seq: 3,
    });
    expect(next.entries).toEqual(state.entries);
});

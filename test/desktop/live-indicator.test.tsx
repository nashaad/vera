import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { Block, SessionWatch } from "../../clients/ui/src/session/model.ts";
import { Transcript } from "../../clients/ui/src/session/Transcript.tsx";
import { initialWatch, reduceWatch } from "../../clients/ui/src/session/transcript.ts";
import { parseSessionLine, type SessionMessage } from "../../clients/ui/src/session/wire.ts";

function line(value: unknown): SessionMessage {
    const message = parseSessionLine(JSON.stringify(value));
    if (message === undefined) throw new Error("test line did not parse");
    return message;
}

// A turn whose work predates a compaction checkpoint, then a call that is still running.
function midTurnWatch(): SessionWatch {
    const now = Date.now();
    let state = reduceWatch(initialWatch("a1"), line({ type: "attached" }));
    state = reduceWatch(state, line({ type: "history", entries: [], status: "idle" }));
    state = reduceWatch(state, line({ type: "user_prompt", content: "map the transect" }));
    state = reduceWatch(state, line({ type: "status", state: "working" }));
    state = reduceWatch(state, line({
        type: "history",
        entries: [
            { kind: "user", id: "u1", text: "map the transect", recordedAt: now - 12 * 60_000 },
            { kind: "tool", id: "t1", tool: "bash", args: { command: "bun run survey" } },
            { kind: "tool_result", id: "x1", tool: "bash", output: "started", isError: false, recordedAt: now - 60_000 },
        ],
    }));
    return reduceWatch(state, line({ type: "tool_started", tool: "bash", args: { command: "sleep 9" } }));
}

const html = (blocks: readonly Block[], running: boolean): string =>
    renderToStaticMarkup(createElement(Transcript, { blocks, running, sessionId: "a1" }));

describe("the live turn's tail", () => {
    test("@core a running turn keeps a status line after a mid-turn checkpoint", () => {
        const watch = midTurnWatch();
        expect(watch.status).toBe("working");
        const rendered = html([...watch.history, ...watch.live], watch.status !== "idle");
        expect(rendered).toContain("live-status");
        expect(rendered).toContain("Running");
        expect(rendered).toContain("sleep 9");
        expect(rendered).not.toContain("working-head");
        expect(rendered).not.toContain("turn-actions");
    });

    test("the same work after the turn ends shows the Worked divider and its actions", () => {
        let watch = midTurnWatch();
        watch = reduceWatch(watch, line({ type: "turn_finished" }));
        expect(watch.status).toBe("idle");
        const rendered = html([...watch.history, ...watch.live], watch.status !== "idle");
        expect(rendered).toContain("working-head");
        expect(rendered).toContain("Worked");
        expect(rendered).toContain("turn-actions");
        expect(rendered).not.toContain("live-status");
    });

    test("a compaction notice at the tail does not hide the status line", () => {
        let watch = midTurnWatch();
        watch = reduceWatch(watch, line({
            type: "compaction",
            phase: "finished",
            strategy: "summarize",
            outcome: "compacted",
            before: 100_000,
            after: 20_000,
        }));
        const rendered = html([...watch.history, ...watch.live], watch.status !== "idle");
        expect(rendered).toContain("Compacted the conversation");
        expect(rendered).toContain("live-status");
        expect(rendered).not.toContain("working-head");
    });
});

import { expect, spyOn, test } from "bun:test";
import { elapsedWorkingTime, observeActivity, workingLineText } from "../../clients/tui/main/watchers.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { applyAgentUpdate, createTuiState } from "../../clients/tui/state.ts";
import { EMPTY_TURN_METER } from "../../clients/tui/turn-meter.ts";

test("activity durations follow the monotonic clock across a wall clock jump", () => {
    let monotonic = 1_000;
    let wall = 100_000;
    const clock = spyOn(performance, "now").mockImplementation(() => monotonic);
    const wallClock = spyOn(Date, "now").mockImplementation(() => wall);
    try {
        const rt = { state: createTuiState(), turnMeter: EMPTY_TURN_METER } as TuiRuntime;
        observeActivity(rt, { type: "status", state: "working", seq: 1 });
        const thought = { type: "assistant_thinking", text: "sailing", seq: 2 } as const;
        observeActivity(rt, thought);
        rt.state = applyAgentUpdate(rt.state, thought);
        monotonic += 2_000;
        wall += 962_000;
        expect(elapsedWorkingTime(rt)).toBe("2s");
        expect(workingLineText(rt, 120)).toContain("thought 2s");
        observeActivity(rt, { type: "assistant_delta", text: "done", seq: 3 });
        expect(rt.turnMeter.thoughtMs).toBe(2_000);
        expect(rt.state.entries.map((entry) => entry.text)).toContain("Reasoning summary: 2.0s");
    } finally {
        clock.mockRestore();
        wallClock.mockRestore();
    }
});

import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { clearStaleImageFailures, imageFailure, imageFailures, recordImageFailure } from "../src/image-failures.ts";

const source = "![crow](./missing.png)";

function remember(state: EditorState, from: number, src = "./missing.png"): EditorState {
    return state.update({ effects: recordImageFailure.of({ from, to: from + source.length, src, version: 1 }) }).state;
}

describe("failed image positions", () => {
    test("map with edits, retain size changes and discard removed images", () => {
        let state = EditorState.create({ doc: `${source}\n\n${source}`, extensions: [imageFailures] });
        state = remember(state, 0);
        state = remember(state, source.length + 2);
        expect(state.field(imageFailures).size).toBe(2);
        state = state.update({ changes: { from: 0, insert: "intro\n\n" } }).state;
        const first = "intro\n\n".length;
        const second = first + source.length + 2;
        expect(imageFailure(state, first, "./missing.png", 1).failed).toBe(true);
        expect(imageFailure(state, second, "./missing.png", 1).failed).toBe(true);
        state = state.update({ changes: { from: first + 6, insert: "|80" } }).state;
        expect(imageFailure(state, first, "./missing.png", 1).failed).toBe(true);
        const firstEnd = first + source.length + 3;
        state = state.update({ changes: { from: first, to: firstEnd, insert: "ordinary text" } }).state;
        expect(state.field(imageFailures).size).toBe(1);
        const movedSecond = first + "ordinary text\n\n".length;
        expect(imageFailure(state, movedSecond, "./missing.png", 1).failed).toBe(true);
    });

    test("a changed source clears only that image's previous failure", () => {
        let state = EditorState.create({ doc: `${source}\n\n${source}`, extensions: [imageFailures] });
        state = remember(state, 0);
        state = remember(state, source.length + 2);
        const changed = imageFailure(state, 0, "./new.png", 1);
        expect(changed.failed).toBe(false);
        expect(changed.stale).toHaveLength(1);
        state = state.update({ effects: clearStaleImageFailures(changed.stale) }).state;
        expect(imageFailure(state, 0, "./missing.png", 1).failed).toBe(false);
        expect(imageFailure(state, source.length + 2, "./missing.png", 1).failed).toBe(true);
        expect(imageFailure(state, source.length + 2, "./missing.png", 2).failed).toBe(false);
    });
});

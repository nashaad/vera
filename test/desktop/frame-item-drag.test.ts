import { expect, test } from "bun:test";

import { frameDragItem, nextFrameDragSequence } from "../../clients/ui/src/workbench/drag.tsx";

const nonce = "12345678-1234-4abc-8abc-123456789abc";

test("frame item drag validates bounded identity and UUID nonce", () => {
    expect(frameDragItem({ type: "note", id: "a", nonce })).toEqual({ type: "note", id: "a", nonce });
    for (const value of [
        null, [], {},
        { type: "", id: "a", nonce },
        { type: "x".repeat(201), id: "a", nonce },
        { type: "note", id: "", nonce },
        { type: "note", id: "x".repeat(2049), nonce },
        { type: "note", id: "a", nonce: "not-a-uuid" },
        { type: "note", id: "a", nonce: "12345678-1234-1abc-8abc-123456789abc" },
    ]) expect(frameDragItem(value)).toBeUndefined();
});

test("drag sequences reject replay and remain bounded past 1024", () => {
    let previous = 0;
    for (let sequence = 1; sequence <= 2048; sequence++) {
        expect(nextFrameDragSequence(sequence, previous)).toBe(sequence);
        previous = sequence;
    }
    for (const sequence of [2048, 2047, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "2049", undefined]) {
        expect(nextFrameDragSequence(sequence, previous)).toBeUndefined();
    }
    expect(nextFrameDragSequence(1, 0)).toBe(1);
});

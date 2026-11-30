import { expect, test } from "bun:test";
import { ConflictBuffer } from "../../../extensions/notes/browser/conflict-buffer.ts";
import { merge3 } from "../../../extensions/notes/core/merge3.ts";

function expectClean(base: string, mine: string, head: string, expected: string): void {
    const buffer = new ConflictBuffer();
    const result = buffer.prepare(base, mine, head);
    buffer.replace(result.conflicts);
    expect(result.text).toBe(expected);
    expect(result.conflicts).toHaveLength(0);
    expect(buffer.project(result.text)).toBe(expected);
}

test("@core applies a remote edit to a moved paragraph after repeated lines", () => {
    expectClean("same\nsame\nA\nB\n", "same\nsame\nB\nA\n", "same\nsame\nA\nB edited\n", "same\nsame\nB edited\nA\n");
});

test("@core protects a local replacement when the remote position is ambiguous", () => {
    const base = "same\nsame\nA\nB\n";
    const mine = "same\nsame\nX\nA\n";
    const head = "same\nsame\nA edited\nB\n";
    const buffer = new ConflictBuffer();
    const result = buffer.prepare(base, mine, head);
    buffer.replace(result.conflicts);
    expect(result.text).toBe(mine);
    expect(buffer.list(result.text)).toHaveLength(1);
    expect(buffer.list(result.text)[0]).toMatchObject({ from: 0, mine, kept: head });
    expect(buffer.project(result.text)).toBe(head);
});

test("@core merges a local replacement before an identified remote edit", () => {
    expectClean(
        "same\nsame\nA ^a\nB ^b\n",
        "same\nsame\nX\nA ^a\n",
        "same\nsame\nA edited ^a\nB ^b\n",
        "same\nsame\nX\nA edited ^a\n",
    );
});

test("@core moves an identified repeated paragraph alongside a remote edit", () => {
    const base = "same ^first\nsame ^second\nother\n";
    const mine = "same ^second\nother\nsame ^first\n";
    const head = "same ^first\nsame edited ^second\nother\n";
    expectClean(base, mine, head, "same edited ^second\nother\nsame ^first\n");
});

test("@core reports a conflict when both sides edit a repeated paragraph", () => {
    const base = "same\nsame\nlast\n";
    const mine = "mine\nsame\nlast\n";
    const head = "theirs\nsame\nlast\n";
    expect(merge3(base, mine, head)).toMatchObject({
        ok: true,
        text: "theirs\nsame\nlast\n",
        conflicts: [{ at: 0, id: null, kept: "theirs\nsame", mine: "mine\nsame" }],
    });
});

test("@core keeps an insertion immediately before an edited paragraph outside the conflict", () => {
    const base = "Start\nTarget ^id\nEnd\n";
    const mine = "Start\nAdded\nTarget mine ^id\nEnd\n";
    const head = "Start\nTarget head ^id\nEnd\n";
    const core = merge3(base, mine, head);
    expect(core).toMatchObject({
        ok: true,
        text: "Start\nAdded\nTarget head ^id\nEnd\n",
        conflicts: [{ at: 2, id: "id", mine: "Target mine ^id", kept: "Target head ^id" }],
    });
    const buffer = new ConflictBuffer();
    const result = buffer.prepare(base, mine, head);
    buffer.replace(result.conflicts);
    expect(result.text).toBe(mine);
    expect(buffer.list(result.text)).toHaveLength(1);
    expect(buffer.list(result.text)[0]!.mine).toBe("Target mine ^id\n");
    expect(buffer.project(result.text)).toBe("Start\nAdded\nTarget head ^id\nEnd\n");
});

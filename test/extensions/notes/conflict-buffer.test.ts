import { expect, test } from "bun:test";
import { ConflictBuffer, UntrackedConflictError } from "../../../extensions/notes/browser/conflict-buffer.ts";
import type { NoteTextChange } from "../../../extensions/notes/types.ts";

function edit(buffer: ConflictBuffer, text: string, changes: readonly NoteTextChange[]): string {
    buffer.map(changes, text);
    let result = text;
    for (const change of [...changes].reverse()) {
        result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return result;
}

test("@core conflict projection retains typing without protecting the next paragraph", () => {
    const buffer = new ConflictBuffer();
    const first = buffer.prepare("Old\nNext\n", "Mine\nNext\n", "Theirs\nNext\n");
    buffer.replace(first.conflicts);
    let text = edit(buffer, first.text, [{ from: 4, to: 4, insert: "!" }]);
    expect(text).toBe("Mine!\nNext\n");
    expect(buffer.project(text)).toBe("Theirs\nNext\n");
    const next = text.indexOf("Next");
    text = edit(buffer, text, [{ from: next, to: next, insert: "New " }]);
    expect(buffer.project(text)).toBe("Theirs\nNew Next\n");
    const id = buffer.list(text)[0]!.id;
    const patch = buffer.resolve(id, "theirs", text);
    text = edit(buffer, text, patch);
    expect(text).toBe("Theirs\nNew Next\n");
});

test("@core repeated-paragraph conflicts keep the draft and project the stored text", () => {
    const base = "same\nsame\nlast\n";
    const mine = "mine\nsame\nlast\n";
    for (const head of ["same\ntheirs\nlast\n", "theirs\nsame\nlast\n"]) {
        const buffer = new ConflictBuffer();
        const result = buffer.prepare(base, mine, head);
        buffer.replace(result.conflicts);
        expect(result.text).toBe(mine);
        expect(buffer.isPaused()).toBe(false);
        expect(buffer.list(result.text)).toHaveLength(1);
        expect(buffer.list(result.text)[0]!.from).toBe(0);
        expect(buffer.project(result.text)).toBe(head);
    }
});

test("@core a collapsed conflict range pauses projection", () => {
    const buffer = new ConflictBuffer();
    const first = buffer.prepare("Old\nNext\n", "Mine\nNext\n", "Theirs\nNext\n");
    buffer.replace(first.conflicts);
    const region = buffer.list(first.text)[0]!;
    const text = edit(buffer, first.text, [{ from: region.from, to: region.to, insert: "" }]);
    expect(buffer.isPaused()).toBe(true);
    expect(() => buffer.project(text)).toThrow(UntrackedConflictError);
});

test("@core equal conflict text stays at its returned positions", () => {
    const buffer = new ConflictBuffer();
    const result = buffer.prepare(
        "Anchor\n\nFirst\n\nMiddle\n\nSecond\n\nEnd\n",
        "Anchor\n\nMine\n\nMiddle\n\nMine\n\nEnd\n",
        "Anchor\n\nTheirs\n\nMiddle\n\nTheirs\n\nEnd\n",
    );
    buffer.replace(result.conflicts);
    expect(result.text).toBe("Anchor\n\nMine\n\nMiddle\n\nMine\n\nEnd\n");
    expect(buffer.list(result.text)).toHaveLength(2);
    expect(buffer.project(result.text)).toBe("Anchor\n\nTheirs\n\nMiddle\n\nTheirs\n\nEnd\n");
});

test("@core unresolved conflicts track new remote text and clear on convergence", () => {
    const buffer = new ConflictBuffer();
    const first = buffer.prepare("Old\nOther\n", "Mine\nOther\n", "Theirs\nOther\n");
    buffer.replace(first.conflicts);
    const unrelated = buffer.prepare("Theirs\nOther\n", first.text, "Theirs\nUpdated\n");
    buffer.replace(unrelated.conflicts);
    expect(unrelated.text).toBe("Mine\nUpdated\n");
    expect(buffer.project(unrelated.text)).toBe("Theirs\nUpdated\n");
    const changed = buffer.prepare("Theirs\nUpdated\n", unrelated.text, "Newest\nUpdated\n");
    buffer.replace(changed.conflicts);
    expect(buffer.project(changed.text)).toBe("Newest\nUpdated\n");
    const converged = buffer.prepare("Newest\nUpdated\n", changed.text, "Mine\nUpdated\n");
    expect(converged.text).toBe("Mine\nUpdated\n");
    expect(converged.conflicts).toHaveLength(0);
});

test("@core deletion conflicts and CRLF keep their exact stored text", () => {
    const deleted = new ConflictBuffer();
    const first = deleted.prepare("Old\r\nNext\r\n", "Next\r\n", "Theirs\r\nNext\r\n");
    deleted.replace(first.conflicts);
    expect(first.text).toBe("Next\r\n");
    expect(deleted.project(first.text)).toBe("Theirs\r\nNext\r\n");
    const patch = deleted.resolve(deleted.list(first.text)[0]!.id, "theirs", first.text);
    expect(edit(deleted, first.text, patch)).toBe("Theirs\r\nNext\r\n");
});

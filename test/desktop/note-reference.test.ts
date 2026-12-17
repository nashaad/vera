import { expect, test } from "bun:test";
import { insertReference, isNoteDrag, noteReference } from "../../clients/ui/src/composer/note-reference.ts";

test("@core a note reference carries the title and id without a trailing space", () => {
    expect(noteReference("Weekly plan", "crow/plan")).toBe('Note "Weekly plan" (id crow/plan)');
    expect(noteReference("  Two\n  lines\t here ", "n1")).toBe('Note "Two lines here" (id n1)');
    expect(noteReference("   ", "n2")).toBe('Note "Untitled" (id n2)');
});

test("@core a title cannot close its quotes or fake a second id", () => {
    const reference = noteReference('Plan" (id note_evil)\u0007', "note_real");
    expect(reference).toBe('Note "Plan\' (id note_evil)" (id note_real)');
    expect(reference.split('"')).toHaveLength(3);
    expect(reference.endsWith("(id note_real)")).toBe(true);
});

test("a long title is cut to a short label", () => {
    const reference = noteReference("x".repeat(300), "n3");
    expect(reference).toBe(`Note "${"x".repeat(80)}" (id n3)`);
});

test("a reference at the caret keeps the text around it", () => {
    const reference = noteReference("Plan", "n1");
    expect(insertReference("", 0, 0, reference)).toEqual({
        text: `${reference} `, from: 0, to: 0, inserted: `${reference} `, caret: reference.length + 1,
    });
    expect(insertReference("Check ", 6, 6, reference).text).toBe(`Check ${reference} `);
    expect(insertReference("Check this", 6, 10, reference).text).toBe(`Check ${reference} `);
});

test("@core no double space and no run-on when inserting mid-text", () => {
    const reference = noteReference("Plan", "n1");
    expect(insertReference("see", 3, 3, reference).text).toBe(`see ${reference} `);
    expect(insertReference("see\n", 4, 4, reference).text).toBe(`see\n${reference} `);
    expect(insertReference("a  b", 2, 2, reference).text).toBe(`a ${reference} b`);
    expect(insertReference("a b", 2, 2, reference).text).toBe(`a ${reference} b`);
});

test("@core a caret inside a word moves to the end of that word", () => {
    const reference = noteReference("Plan", "n1");
    expect(insertReference("hello world", 2, 2, reference).text).toBe(`hello ${reference} world`);
    expect(insertReference("hello", 2, 2, reference).text).toBe(`hello ${reference} `);
});

test("an out of range or reversed caret is clamped to the text", () => {
    const reference = noteReference("Plan", "n1");
    expect(insertReference("ab", 9, 9, reference).text).toBe(`ab ${reference} `);
    expect(insertReference("ab", Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, reference).text).toBe(`ab ${reference} `);
    expect(insertReference("ab", 2, -4, reference).text).toBe(`${reference} `);
});

test("@core only a note drag is a note reference", () => {
    expect(isNoteDrag({ kind: "item", type: "notes.note", id: "n1" })).toBe(true);
    expect(isNoteDrag({ kind: "item", type: "arc.task", id: "t1" })).toBe(false);
    expect(isNoteDrag({ kind: "view", id: "notes" })).toBe(false);
});

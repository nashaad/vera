import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";

function restore(historical: string, head: string, expected: string): void {
    const dir = mkdtempSync(join(tmpdir(), "notes-restore-boundary-"));
    const store = NotesStore.open(join(dir, "notes.db"));
    try {
        const note = store.create({ title: "Crow", text: historical, author: "person" });
        store.create({ title: "Map", text: "[[Crow#^gold]]", author: "person" });
        store.save({ id: note.id, baseRev: 1, text: head, author: "person" });
        expect(store.resolveLink("Crow", "gold").status).toBe("deleted");
        store.restoreBlock({ id: note.id, blockId: "gold", author: "person" });
        expect(store.read(note.id)?.text).toBe(expected);
        expect(store.resolveLink("Crow", "gold").status).toBe("resolved");
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

for (const [name, neighbour] of [
    ["list", "- crow\n- sail"],
    ["quote", "> crow\n> sail"],
    ["table", "| crow | sail |\n| --- | --- |\n| gold | map |"],
    ["nested list", "- crow\n  - sail\n    - gold\n- map"],
] as const) {
    for (const newline of ["\n", "\r\n"]) {
        const block = neighbour.replaceAll("\n", newline);
        test(`paragraph restores after ${name} at end with ${JSON.stringify(newline)}`, () => {
            restore(`${block}${newline}${newline}treasure ^gold${newline}`, `${block}${newline}`,
                `${block}${newline}${newline}treasure ^gold${newline}`);
        });
        test(`paragraph restores before ${name} with ${JSON.stringify(newline)}`, () => {
            restore(`treasure ^gold${newline}${newline}${block}${newline}`, `${block}${newline}`,
                `treasure ^gold${newline}${newline}${block}${newline}`);
        });
    }
}

test("an item neighbour does not split it from newly added children", () => {
    restore("- crow\n- sail\n\ntreasure ^gold\n", "- crow\n  - map\n- sail\n  - compass\n",
        "- crow\n  - map\n- sail\n  - compass\n\ntreasure ^gold\n");
});

test("a later item neighbour places the paragraph before its whole list", () => {
    restore("treasure ^gold\n\n- crow\n- sail\n", "- crow\n  - map\n- sail\n  - compass\n",
        "treasure ^gold\n\n- crow\n  - map\n- sail\n  - compass\n");
});

test("paragraph appends when no historic neighbour remains", () => {
    restore("old\n\ntreasure ^gold\n\nlost\n", "- new\n  - child\n",
        "- new\n  - child\n\ntreasure ^gold\n");
});

for (const newline of ["\n", "\r\n"]) {
    const text = (value: string) => value.replaceAll("\n", newline);
    test(`item restores after a nested list without splitting children with ${JSON.stringify(newline)}`, () => {
        restore(text("- crow\n  - sail\n- treasure ^gold\n- map\n"),
            text("- crow\n  - sail\n    - compass\n- map\n  - island\n"),
            text("- crow\n  - sail\n    - compass\n- map\n  - island\n\n- treasure ^gold\n"));
    });
    test(`item restores before a nested list without splitting children with ${JSON.stringify(newline)}`, () => {
        restore(text("- treasure ^gold\n- crow\n  - sail\n"),
            text("- crow\n  - sail\n    - compass\n"),
            text("- treasure ^gold\n\n- crow\n  - sail\n    - compass\n"));
    });
    test(`item appends when no historic neighbour remains with ${JSON.stringify(newline)}`, () => {
        restore(text("old\n\n- treasure ^gold\n\nlost\n"),
            text("- crow\n  - sail\n"),
            text("- crow\n  - sail\n\n- treasure ^gold\n"));
    });
}

test("whole structural block appends after a changed nested list", () => {
    restore("- crow\n  - sail\n\n> treasure\n\n^gold\n", "- crow\n  - sail\n    - map\n",
        "- crow\n  - sail\n    - map\n\n> treasure\n\n^gold\n");
});

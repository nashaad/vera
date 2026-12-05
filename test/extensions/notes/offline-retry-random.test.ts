import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore, SupersededSaveError } from "../../../extensions/notes/store.ts";

function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state;
    };
}

for (const firstSeed of [1, 101, 201]) test(`@core seeded stale saves preserve independent paragraphs ${firstSeed} to ${firstSeed + 99}`, () => {
    const root = mkdtempSync(join(tmpdir(), "notes-random-retry-"));
    try {
        for (let seed = firstSeed; seed < firstSeed + 100; seed++) {
            const next = random(seed);
            const store = NotesStore.open(join(root, `${seed}.db`));
            try {
                const paragraphs = Array.from({ length: 6 }, (_, i) => `static paragraph ${i}`);
                const base = paragraphs.join("\n\n");
                const note = store.create({ title: "Note", text: base, author: "person" });
                const a = next() % paragraphs.length;
                const b = (a + 1 + next() % (paragraphs.length - 1)) % paragraphs.length;
                const markerA = `marker${seed}Aend`;
                const markerB = `marker${seed}Bend`;
                const first = { id: note.id, baseRev: note.headRev, text: base.replace(paragraphs[a]!, markerA), editor: { id: "A", seq: 1 }, author: "A" };
                store.save(first);
                store.save({ id: note.id, baseRev: note.headRev, text: base.replace(paragraphs[b]!, markerB), editor: { id: "B", seq: 1 }, author: "B" });
                const before = store.read(note.id);
                expect(() => store.save(first)).toThrow(SupersededSaveError);
                expect(store.read(note.id)).toEqual(before);
                const durable = [before!.text, ...store.conflicts(note.id, { state: "open" }).conflicts.map(row => row.mine)].join("\n");
                expect(durable).toContain(markerA);
                expect(durable).toContain(markerB);
            } finally { store.close(); }
        }
    } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

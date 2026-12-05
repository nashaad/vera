import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { ConflictChoice } from "../../../extensions/notes/types.ts";

for (const boundary of ["start", "end"] as const) {
    for (const ending of ["\n", "\r\n"] as const) {
        for (const insertedKind of ["distinct", "identical", "matching draft"] as const) {
            for (const choice of ["theirs", "mine", "suggested", "edited"] as const satisfies readonly ConflictChoice[]) {
                for (const localInFlight of [false, true]) {
                    test(`@core store boundary ${boundary} ${insertedKind} ${choice} ${JSON.stringify(ending)} local ${localInFlight}`, () => {
                        const root = mkdtempSync(join(tmpdir(), "notes-conflict-boundary-"));
                        const path = join(root, "notes.db");
                        const store = NotesStore.open(path);
                        try {
                            const preceding = `Para14 the crow keeps watch number 14. d1z  d9z ${ending}${ending}`;
                            const following = `${ending}${ending} d7z Para16 the crow keeps watch number 16.${ending}`;
                            const paragraph = "Para15 the crow keeps watch number 15.";
                            const kept = `${paragraph} d8z `;
                            const mine = choice === "suggested" ? paragraph.replace("crow", "b17z b19z crow") : `${paragraph} b17z  b19z `;
                            const inserted = insertedKind === "identical" ? kept : insertedKind === "matching draft" ? mine : " d12z ";
                            const note = store.create({ title: "Crow", text: preceding + paragraph + following, author: "person" });
                            store.save({ id: note.id, baseRev: note.headRev, text: preceding + kept + following, author: "desktop" });
                            const conflictSave = store.save({ id: note.id, baseRev: note.headRev, text: preceding + mine + following, author: "browser" });
                            expect(conflictSave.conflicts).toHaveLength(1);
                            const row = conflictSave.conflicts[0]!;
                            expect({ base: row.base, mine: row.mine, kept: row.kept }).toEqual({ base: paragraph, mine, kept });
                            const previous = store.read(note.id)!;
                            const head = boundary === "start" ? preceding + inserted + ending + ending + kept + following : preceding + kept + ending + ending + inserted + following;
                            const change = store.save({ id: note.id, baseRev: previous.headRev, text: head, author: "desktop" });
                            const currentMine = localInFlight ? mine.replace("b17z", "b17z local35") : mine;
                            store.save({ id: note.id, baseRev: change.rev, text: head, conflictUpdates: [{ id: row.id, mine: currentMine }], author: "browser" });
                            expect(store.read(note.id)!.text).toBe(head);
                            const stored = store.conflicts(note.id, { state: "open" }).conflicts;
                            expect(stored).toHaveLength(1);
                            expect(stored[0]!.mine).toBe(currentMine);
                            if (!localInFlight) expect(stored[0]!.suggested).toBe(row.suggested);
                            const selected = choice === "theirs" ? kept : choice === "mine" ? currentMine : choice === "edited" ? `${currentMine} edited` : stored[0]!.suggested;
                            expect(selected).not.toBeNull();
                            const left = preceding + inserted + ending + ending + selected + following;
                            const right = preceding + selected + ending + ending + inserted + following;
                            store.resolve({ conflict: row.id, choice, text: choice === "edited" ? `${currentMine} edited` : undefined, author: "browser" });
                            const resolved = store.read(note.id)!.text;
                            if (insertedKind === "distinct") expect(resolved).toBe(boundary === "start" ? left : right);
                            else expect([left, right]).toContain(resolved);
                            expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
                            const reopened = NotesStore.open(path);
                            try {
                                expect(reopened.read(note.id)!.text).toBe(resolved);
                                expect(reopened.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
                            } finally {
                                reopened.close();
                            }
                        } finally {
                            store.close();
                            rmSync(root, { recursive: true, force: true });
                        }
                    });
                }
            }
        }
    }
}

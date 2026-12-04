import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesOfflineError } from "../../../extensions/notes/browser/api.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

for (const mode of ["retry", "leave"] as const) {
    for (const failures of [1, 3]) {
        test(`@core real editor preserves overlapping offline edit after ${failures} unanswered saves via ${mode}`, async () => {
            const restoreDOM = installDOM();
            const root = mkdtempSync(join(tmpdir(), "notes-real-retry-"));
            const store = NotesStore.open(join(root, "notes.db"));
            const note = store.create({ title: "Note", text: "crow sails toward island", author: "person" });
            let loop!: SaveLoop;
            const buffer = new EditorBuffer(document.body, note.text, () => loop.changed(), undefined, [], { source: true });
            const statuses: string[] = [];
            let attempts = 0;
            const replace = (text: string) => buffer.view.dispatch({ changes: { from: 0, to: buffer.view.state.doc.length, insert: text } });
            try {
                loop = new SaveLoop({
                    rev: note.headRev, text: note.text, buffer,
                    setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>, clearTimer: () => {},
                    save: async (baseRev, text, updates, editor) => {
                        attempts++;
                        const result = store.save({ id: note.id, baseRev, text, conflictUpdates: updates, editor, author: "person" });
                        if (attempts <= failures) throw new NotesOfflineError();
                        return result;
                    },
                    saveLeaving: async (baseRev, leaving, updates, editor) => {
                        attempts++;
                        const result = store.save({ id: note.id, baseRev, ...leaving, conflictUpdates: updates, editor, author: "person" });
                        if (attempts <= failures) throw new NotesOfflineError();
                        return result;
                    },
                    onStatus: (status, message) => statuses.push(message ?? status), onConflicts: () => {},
                });
                replace("crow sails toward island safely");
                expect(await loop.saveForPoll()).toBe(false);
                expect(store.read(note.id)!.text).toBe("crow sails toward island safely");
                replace("crow sails toward lagoon safely");
                for (let i = 1; i < failures; i++) expect(await loop.saveNow()).toBe(false);
                const head = store.read(note.id)!;
                store.save({ id: note.id, baseRev: head.headRev, text: "crow sails toward harbor safely", author: "other" });
                if (mode === "leave") {
                    loop.leave();
                    await loop.waitForPending();
                    loop.resume();
                }
                await loop.saveNow();
                const disk = NotesStore.open(join(root, "notes.db"));
                try {
                    const saved = disk.read(note.id)!.text;
                    const conflicts = disk.conflicts(note.id, { state: "open" }).conflicts;
                    const durable = [saved, ...conflicts.flatMap(row => [row.mine, row.kept])].join("\n");
                    expect(durable).toContain("harbor");
                    expect(durable).toContain("lagoon");
                    expect(buffer.getText().includes("lagoon") || conflicts.some(row => row.mine.includes("lagoon"))).toBe(true);
                    expect(statuses.at(-1)).toBe("saved");
                } finally { disk.close(); }
            } finally {
                loop?.stop();
                buffer.destroy();
                store.close();
                rmSync(root, { recursive: true, force: true });
                restoreDOM();
            }
        });
    }
}

for (const mode of ["retry", "leave"] as const) {
    test(`@core expired offline predecessor preserves overlapping edits via ${mode}`, async () => {
        const restoreDOM = installDOM();
        const root = mkdtempSync(join(tmpdir(), "notes-expired-retry-"));
        const store = NotesStore.open(join(root, "notes.db"));
        const note = store.create({ title: "Note", text: "crow sails toward island", author: "person" });
        const realNow = Date.now;
        let now = realNow();
        let loop!: SaveLoop;
        const buffer = new EditorBuffer(document.body, note.text, () => loop.changed(), undefined, [], { source: true });
        const statuses: string[] = [];
        let attempts = 0;
        const replace = (text: string) => buffer.view.dispatch({ changes: { from: 0, to: buffer.view.state.doc.length, insert: text } });
        try {
            Date.now = () => now;
            loop = new SaveLoop({
                rev: note.headRev, text: note.text, buffer,
                setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>, clearTimer: () => {},
                save: async (baseRev, text, updates, editor) => {
                    attempts++;
                    const result = store.save({ id: note.id, baseRev, text, conflictUpdates: updates, editor, author: "person" });
                    if (attempts === 1) throw new NotesOfflineError();
                    return result;
                },
                saveLeaving: async (baseRev, leaving, updates, editor) => {
                    attempts++;
                    const result = store.save({ id: note.id, baseRev, ...leaving, conflictUpdates: updates, editor, author: "person" });
                    if (attempts === 1) throw new NotesOfflineError();
                    return result;
                },
                onStatus: (status, message) => statuses.push(message ?? status), onConflicts: () => {},
            });
            replace("crow sails toward island safely");
            expect(await loop.saveForPoll()).toBe(false);
            expect(store.read(note.id)!.text).toBe("crow sails toward island safely");
            replace("crow sails toward lagoon safely");
            now += 120_001;
            const head = store.read(note.id)!;
            store.save({ id: note.id, baseRev: head.headRev, text: "crow sails toward harbor safely", author: "other" });
            if (mode === "leave") {
                loop.leave();
                await loop.waitForPending();
                loop.resume();
            }
            expect(await loop.saveNow()).toBe(true);
            const saved = store.read(note.id)!.text;
            const conflicts = store.conflicts(note.id, { state: "open" }).conflicts;
            const drafts = conflicts.map(row => row.mine).sort();
            const durable = [saved, ...drafts].join("\n");
            expect(saved).toBe("crow sails toward harbor safely");
            expect(drafts).toEqual(mode === "retry"
                ? ["crow sails toward island safely", "crow sails toward lagoon safely"]
                : ["crow sails toward lagoon safely"]);
            expect(durable.match(/\blagoon\b/g)).toHaveLength(1);
            expect(durable.match(/\bharbor\b/g)).toHaveLength(1);
            expect(statuses.at(-1)).toBe("saved");
        } finally {
            Date.now = realNow;
            loop?.stop();
            buffer.destroy();
            store.close();
            rmSync(root, { recursive: true, force: true });
            restoreDOM();
        }
    });
}

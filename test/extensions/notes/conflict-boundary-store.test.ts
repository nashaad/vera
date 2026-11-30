import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConflictBuffer } from "../../../extensions/notes/browser/conflict-buffer.ts";
import { prepareConflictSave } from "../../../extensions/notes/browser/conflict-save.ts";
import { draftText, placeConflict } from "../../../extensions/notes/browser/conflict-placement.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { ConflictChoice } from "../../../extensions/notes/types.ts";

const before = "Para14 the crow keeps watch number 14. d1z  d9z \n\n";
const paragraph = "Para15 the crow keeps watch number 15.";
const after = "\n\n d7z Para16 the crow keeps watch number 16.\n";

type Mode = "live" | "save";
type Boundary = "start" | "end";

function exerciseBoundary(mode: Mode, boundary: Boundary, identical: boolean, choice: ConflictChoice, ending: string, localInFlight = false, matchMine = false): void {
    const preceding = before.replaceAll("\n", ending);
    const following = after.replaceAll("\n", ending);
    const kept = `${paragraph} d8z `;
    const mine = choice === "suggested" ? paragraph.replace("crow", "b17z b19z crow") : `${paragraph} b17z  b19z `;
    const inserted = matchMine ? mine : identical ? kept : " d12z ";
    const addition = inserted + ending + ending;
    const endAddition = ending + inserted + ending;
    const root = mkdtempSync(join(tmpdir(), "notes-conflict-boundary-"));
    const path = join(root, "notes.db");
    const store = NotesStore.open(path);
    try {
        const base = preceding + paragraph + following;
        const desktop = preceding + kept + following;
        const browser = preceding + mine + following;
        const note = store.create({ title: "Crow", text: base, author: "person" });
        store.save({ id: note.id, baseRev: note.headRev, text: desktop, author: "desktop" });
        const conflictSave = store.save({ id: note.id, baseRev: note.headRev, text: browser, author: "browser" });
        expect(conflictSave.conflicts).toHaveLength(1);
        const row = conflictSave.conflicts[0]!;
        expect({ base: row.base, mine: row.mine, kept: row.kept }).toEqual({ base: paragraph, mine, kept });
        const previous = store.read(note.id)!;
        const placement = placeConflict(row, previous.text, browser);
        expect(placement).toBeDefined();
        const buffer = new ConflictBuffer();
        buffer.replace([{ id: row.id, from: placement!.from, to: placement!.to, mine: mine + ending, kept: kept + ending, blockId: row.blockId ?? null }]);
        const newHead = boundary === "start"
            ? preceding + addition + kept + following
            : preceding + kept + ending + endAddition + following.slice(ending.length);
        const change = store.save({ id: note.id, baseRev: previous.headRev, text: newHead, author: "desktop" });
        const head = store.read(note.id)!.text;
        expect(head).toBe(newHead);
        const current = localInFlight ? browser.replace("b17z", "b17z local35") : browser;
        const currentMine = localInFlight ? mine.replace("b17z", "b17z local35") : mine;
        const mapped = mode === "live"
            ? buffer.prepare(previous.text, current, head)
            : prepareConflictSave(previous.text, head, current, { text: browser, conflicts: buffer.list(browser) }, []);
        buffer.replace(mapped.conflicts);
        expect(mapped.conflicts).toHaveLength(1);
        const left = preceding + addition + currentMine + following;
        const right = preceding + currentMine + ending + endAddition + following.slice(ending.length);
        if (identical || matchMine) expect([left, right]).toContain(mapped.text);
        else expect(mapped.text).toBe(boundary === "start" ? left : right);
        const tracked = buffer.list(mapped.text)[0]!;
        expect(tracked.mine).toBe(currentMine + ending);
        expect(tracked.kept).toBe(kept + ending);
        expect(buffer.project(mapped.text)).toBe(head);
        const draft = draftText(tracked.mine);
        store.save({ id: note.id, baseRev: change.rev, text: buffer.project(mapped.text), conflictUpdates: [{ id: row.id, mine: draft }], author: "browser" });
        expect(store.read(note.id)!.text).toBe(head);
        const saved = store.conflicts(note.id, { state: "open" }).conflicts;
        expect(saved).toHaveLength(1);
        const stored = saved[0]!;
        expect(stored.mine).toBe(currentMine);
        if (!localInFlight) expect(stored.suggested).toBe(row.suggested);
        if (choice === "suggested") {
            expect(row.suggested).toContain("b17z");
            expect(row.suggested).toContain("b19z");
            expect(row.suggested).toContain("d8z");
        }
        const selected = choice === "theirs" ? kept : choice === "mine" ? currentMine : choice === "edited" ? `${currentMine} edited` : stored.suggested;
        expect(selected).not.toBeNull();
        const expected = mapped.text.slice(0, tracked.from) + selected + ending + mapped.text.slice(tracked.to);
        const resolved = store.resolve({ conflict: row.id, choice, text: choice === "edited" ? `${stored.mine} edited` : undefined, author: "browser" });
        const patch = buffer.resolveWithText(row.id, selected + ending, mapped.text)!;
        const visible = mapped.text.slice(0, patch.from) + patch.insert + mapped.text.slice(patch.to);
        expect(visible).toBe(expected);
        expect(store.read(note.id)!.text).toBe(visible);
        expect(buffer.project(visible)).toBe(visible);
        store.save({ id: note.id, baseRev: resolved.rev ?? store.read(note.id)!.headRev, text: buffer.project(visible), author: "browser" });
        expect(store.read(note.id)!.text).toBe(visible);
        expect(store.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
        const reopened = NotesStore.open(path);
        try {
            expect(reopened.read(note.id)!.text).toBe(expected);
            expect(reopened.conflicts(note.id, { state: "open" }).conflicts).toHaveLength(0);
        } finally {
            reopened.close();
        }
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
}

test("@core live and save reconciliation place boundary paragraphs the same way", () => {
    for (const ending of ["\n", "\r\n"]) {
        for (const boundary of ["start", "end"]) {
            for (const inserted of ["Kept K", "Remote D"]) {
                const prefix = `Before${ending}${ending}`;
                const suffix = `${ending}${ending}After`;
                const kept = "Kept K";
                const mine = "Draft M";
                const previous = prefix + kept + suffix;
                const browser = prefix + mine + suffix;
                const head = boundary === "start"
                    ? prefix + inserted + ending + ending + kept + suffix
                    : prefix + kept + ending + ending + inserted + suffix;
                const buffer = new ConflictBuffer();
                buffer.replace([{ id: 1, from: prefix.length, to: prefix.length + mine.length + ending.length, mine: mine + ending, kept: kept + ending, blockId: null }]);
                const live = buffer.prepare(previous, browser, head);
                const save = prepareConflictSave(previous, head, browser, { text: browser, conflicts: buffer.list(browser) }, []);
                expect(save.text).toBe(live.text);
                expect(save.conflicts).toEqual(live.conflicts);
            }
        }
    }
});

for (const mode of ["live", "save"] as const) {
    for (const boundary of ["start", "end"] as const) {
        for (const ending of ["\n", "\r\n"] as const) {
            for (const choice of ["theirs", "mine", "suggested", "edited"] as const satisfies readonly ConflictChoice[]) {
                test(`@core ${mode} ${boundary} matching draft ${choice} ${JSON.stringify(ending)}`, () => {
                    exerciseBoundary(mode, boundary, false, choice, ending, false, true);
                });
            }
            for (const identical of [false, true]) {
                for (const choice of ["theirs", "mine", "suggested", "edited"] as const satisfies readonly ConflictChoice[]) {
                    test(`@core ${mode} ${boundary} ${identical ? "identical" : "distinct"} ${choice} ${JSON.stringify(ending)}`, () => {
                        exerciseBoundary(mode, boundary, identical, choice, ending);
                    });
                    if (mode === "save") {
                        test(`@core local typing during save, ${boundary} ${identical ? "identical" : "distinct"} ${choice} ${JSON.stringify(ending)}`, () => {
                            exerciseBoundary(mode, boundary, identical, choice, ending, true);
                        });
                    }
                }
            }
        }
    }
}

import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApiError, type NotesApi } from "../../../extensions/notes/browser/api.ts";
import { placeConflict } from "../../../extensions/notes/browser/conflict-placement.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { ConflictChoice, NoteConflictUpdate, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

class Clock {
    time = 0;
    private next = 0;
    private tasks = new Map<number, { at: number; run: () => void }>();
    now = () => this.time;
    setTimer = (run: () => void, delay: number): ReturnType<typeof setTimeout> => {
        const id = ++this.next;
        this.tasks.set(id, { at: this.time + delay, run });
        return id as unknown as ReturnType<typeof setTimeout>;
    };
    clearTimer = (id: ReturnType<typeof setTimeout>) => { this.tasks.delete(id as unknown as number); };
    async tick(milliseconds = 1000): Promise<void> {
        this.time += milliseconds;
        for (const [id, task] of this.tasks) {
            if (task.at <= this.time) {
                this.tasks.delete(id);
                task.run();
            }
        }
        await settle();
    }
}

async function settle(): Promise<void> {
    for (let i = 0; i < 100; i++) await Promise.resolve();
}

interface Page {
    note: NoteView;
    editor: EditorView;
    clock: Clock;
    conflictCalls: number;
    updates: NoteConflictUpdate[][];
    results: SaveNoteResult[];
    gate: (() => Promise<void>) | undefined;
    resolveGate: (() => Promise<void>) | undefined;
}

async function withPages(run: (context: {
    store: NotesStore; id: string; a: Page; b: Page; reopen: (page: Page) => void;
}) => Promise<void>): Promise<void> {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-two-page-"));
    const store = NotesStore.open(join(root, "notes.db"));
    const created = store.create({ title: "Chart", text: "crow\n", author: "person" });
    const pages: Page[] = [];
    const open = (page: Page) => {
        const current = store.read(created.id)!;
        const initialConflicts = store.conflicts(created.id, { state: "open" }).conflicts.map(conflict => ({
            conflict, placement: placeConflict(conflict, store.revision(created.id, conflict.rev), current.text),
        }));
        const api = {
            head: async (id: string) => store.headState(id),
            changes: async (id: string, from: number) => store.changes(id, from),
            save: async (id: string, baseRev: number, text: string, updates?: readonly NoteConflictUpdate[]) => {
                page.updates.push([...(updates ?? [])]);
                if (updates?.length && page.gate) await page.gate();
                const result = store.save({ id, baseRev, text, author: "person", conflictUpdates: updates });
                page.results.push(result);
                return result;
            },
            conflicts: async (id: string, state: "open" | "resolved" = "open", before?: number) => {
                page.conflictCalls++;
                const result = store.conflicts(id, { state, before, limit: 50 });
                return { conflicts: result.conflicts, next_before: result.nextBefore };
            },
            resolve: async (conflict: number, choice: ConflictChoice, text?: string) => {
                if (page.resolveGate) await page.resolveGate();
                try {
                    return store.resolve({ conflict, choice, text, author: "person" });
                } catch (error) {
                    if (error instanceof Error && "code" in error) {
                        const current = "currentText" in error ? String(error.currentText) : undefined;
                        throw new NotesApiError(error.message, String(error.code), current);
                    }
                    throw error;
                }
            },
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            read: async (id: string) => {
                const current = store.read(id)!;
                return { rev: current.headRev, title: current.title, text: current.text };
            },
            imageUrl: () => "https://example.test/image",
        } as unknown as NotesApi;
        page.note = new NoteView(api, created.id, { title: current.title, text: current.text, rev: current.headRev }, () => {}, new FakeDesktop(), { pollTiming: page.clock, initialConflicts });
        document.body.append(page.note.element);
        const editor = EditorView.findFromDOM(page.note.element.querySelector(".cm-editor")!);
        if (!editor) throw new Error("Editor not found");
        page.editor = editor;
    };
    const makePage = () => {
        const page = { clock: new Clock(), conflictCalls: 0, updates: [], results: [], gate: undefined } as unknown as Page;
        pages.push(page);
        open(page);
        return page;
    };
    const reopen = (page: Page) => {
        page.note.destroy();
        page.note.element.remove();
        open(page);
    };
    try {
        const a = makePage();
        const b = makePage();
        await run({ store, id: created.id, a, b, reopen });
    } finally {
        for (const page of pages) {
            page.note.destroy();
            page.note.element.remove();
        }
        store.close();
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
}

function words(text: string): string[] {
    return text.match(/\b[a-z0-9]+\b/g) ?? [];
}

function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state;
    };
}

async function click(page: Page, label: string): Promise<void> {
    const button = Array.from(page.note.element.querySelectorAll<HTMLButtonElement>(".notes-conflict-box button"))
        .find(item => item.textContent === label);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    button!.click();
    await settle();
}

for (const seed of [17, 91, 2027]) {
    test(`seed ${seed}: two editors account for every word across conflict choices`, async () => {
        await withPages(async ({ store, id, a, b, reopen }) => {
            const next = random(seed);
            const typed = new Set<string>();
            const discarded = new Set<string>();
            const choices = ["Keep theirs", "Use mine", "Use suggested", "Edit"] as const;
            for (let round = 0; round < choices.length; round++) {
                for (const page of [a, b]) {
                    for (let pause = next() % 3; pause > 0; pause--) await page.clock.tick();
                }
                const first = next() % 2 === 0 ? a : b;
                const second = first === a ? b : a;
                for (const [index, page] of [first, second].entries()) {
                    const word = `s${seed}r${round}p${index}`;
                    typed.add(word);
                    const line = page.editor.state.doc.line(1);
                    const anchor = line.text.includes("crow") ? "crow" : "raven";
                    const from = line.from + line.text.indexOf(anchor);
                    const insert = index === 0 ? `${anchor === "crow" ? "raven" : "crow"} ${word}` : `${word} ${anchor}`;
                    for (const part of words(insert)) typed.add(part);
                    page.editor.dispatch({ changes: { from, to: from + anchor.length, insert } });
                    await page.clock.tick(1 + next() % 20);
                }
                expect(await first.note.flush()).toBe(true);
                await second.clock.tick();
                expect(await second.note.flush()).toBe(true);
                expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(1);
                reopen(first);
                await settle();
                const page = round % 2 === 0 ? first : second;
                const row = store.conflicts(id, { state: "open" }).conflicts[0]!;
                const choice = choices[round]!;
                let selected = choice === "Keep theirs" ? row.kept : choice === "Use mine" ? row.mine : row.suggested;
                if (choice === "Edit") {
                    await click(page, "Edit");
                    const textarea = page.note.element.querySelector<HTMLTextAreaElement>(".notes-conflict-editor textarea")!;
                    selected = `${row.mine} edited${seed}r${round}`;
                    typed.add(`edited${seed}r${round}`);
                    textarea.value = selected;
                    textarea.dispatchEvent(new Event("input", { bubbles: true }));
                    await click(page, "Apply");
                } else {
                    expect(selected).not.toBeNull();
                    await click(page, choice);
                }
                expect(store.conflicts(id, { state: "open" }).conflicts).toHaveLength(0);
                expect(store.read(id)!.text).toContain(selected!);
                const keptWords = new Set(words(selected!));
                for (const word of words(`${row.kept} ${row.mine}`)) {
                    if (!keptWords.has(word)) discarded.add(word);
                }
                await a.clock.tick();
                await b.clock.tick();
                await a.clock.tick();
                await b.clock.tick();
            }
            expect(await a.note.flush()).toBe(true);
            expect(await b.note.flush()).toBe(true);
            const durable = new Set(words(store.read(id)!.text + " " + store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine).join(" ")));
            for (const word of typed) expect({ word, accounted: durable.has(word) || discarded.has(word) }).toEqual({ word, accounted: true });
        });
    }, 10000);
}

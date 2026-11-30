import { EditorView } from "@codemirror/view";
import type { VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import type { NoteMark } from "../../../extensions/notes/types.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";

interface SaveRecord {
    baseRev: number;
    text: string;
}

interface NoteViewTypingHarness {
    mount(text: string, conflict?: boolean): void;
    mountStored(text: string): Promise<void>;
    stored(): Promise<{ text: string; rev: number }>;
    text(): string;
    select(position: number): void;
    jump(position: number): void;
    selection(): { anchor: number; head: number };
    saves(): SaveRecord[];
    saved(): string;
    remote(text: string, start: number, end: number): void;
    destroy(): void;
}

declare global {
    interface Window { noteViewTyping: NoteViewTypingHarness; }
}

let note: NoteView | undefined;
let editor: EditorView;
let saved = "";
let rev = 1;
let marks: NoteMark[] = [];
let saves: SaveRecord[] = [];
let storeId: string | undefined;

async function storeRequest<T>(path: string, body: object): Promise<T> {
    const response = await fetch(`/test/store/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Store ${path} failed: ${response.status}`);
    return response.json() as Promise<T>;
}

const api = {
    backlinks: async () => ({ backlinks: [], next_cursor: null }),
    imageUrl: () => "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    head: async () => ({ rev, title: "Crow", image_version: 0, conflict_version: "0" }),
    changes: async (_id: string, from: number) => {
        if (from >= rev) throw new Error("Expected a newer revision");
        return { rev, text: saved, revisions: [{ rev, author: "agent:crow" }], marks };
    },
    save: async (_id: string, baseRev: number, text: string) => {
        if (baseRev !== rev) throw new Error(`Stale revision ${baseRev}, expected ${rev}`);
        const result = storeId
            ? await storeRequest<{ rev: number; patch: null; conflicts: [] }>("save", { id: storeId, baseRev, text })
            : { rev: rev + 1, patch: null, conflicts: [] };
        saves.push({ baseRev, text });
        saved = text;
        rev = result.rev;
        marks = [];
        return result;
    },
} as unknown as NotesApi;

const desktop = {
    subscribeDraftAvailability: () => () => {},
    offerDraft: () => {},
} as unknown as VeraAnnexDesktopContext;

window.noteViewTyping = {
    mount(text, hasConflict = false) {
        note?.destroy();
        document.getElementById("editor")!.replaceChildren();
        saved = text;
        rev = 1;
        storeId = undefined;
        saves = [];
        marks = [];
        const conflict = { id: 1, doc: "note_1", rev: 1, at: 0, blockId: null, kept: text, base: text, mine: text, suggested: null, author: "person", state: "open" as const, createdAt: 1 };
        const initialConflicts = hasConflict ? [{ conflict, placement: { from: 0, to: text.length, touched: false } }] : [];
        note = new NoteView(api, "note_1", { rev, title: "Crow", text }, () => {}, desktop, { initialConflicts });
        note.element.style.height = "600px";
        document.getElementById("editor")!.append(note.element);
        const found = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
        if (!found) throw new Error("NoteView editor not found");
        editor = found;
    },
    async mountStored(text) {
        const created = await storeRequest<{ id: string; rev: number }>("create", { text });
        window.noteViewTyping.mount(text);
        storeId = created.id;
        rev = created.rev;
    },
    async stored() {
        if (!storeId) throw new Error("No stored note is open");
        return storeRequest("read", { id: storeId });
    },
    text: () => note!.text(),
    select(position) {
        editor.dispatch({ selection: { anchor: position } });
        editor.focus();
    },
    jump(position) {
        editor.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: "center" }) });
        editor.focus();
    },
    selection() {
        const { anchor, head } = editor.state.selection.main;
        return { anchor, head };
    },
    saves: () => saves.slice(),
    saved: () => saved,
    remote(text, start, end) {
        saved = text;
        rev++;
        marks = [{ start, end, author: "agent:crow", rev }];
    },
    destroy() {
        note?.destroy();
        note?.element.remove();
        note = undefined;
    },
};

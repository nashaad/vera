import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type TrashKind = "note" | "folder";

interface Folder { readonly id: string; readonly parent: string | null; readonly title: string }
interface Note { readonly id: string; readonly folder: string | null }

function fileName(title: string, taken: Set<string>): string {
    let base = title.replace(/[/\\:\u0000-\u001f]/g, "-").replace(/^\.+/, "").slice(0, 60).trim() || "Untitled";
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    taken.add(name.toLowerCase());
    return name;
}

// Writes the notes out as Markdown, then removes them. Runs inside the caller's transaction,
// so a failed write removes nothing.
export function trashItem(database: Database, root: string, kind: TrashKind, id: string, remove: (note: string) => void): string[] {
    // Parents come before their children.
    const folders = kind === "folder" ? database.query<Folder, [string]>(
        `WITH RECURSIVE tree(id,parent,title,depth) AS (
            SELECT id,parent,title,0 FROM note_folders WHERE id=?
            UNION ALL SELECT f.id,f.parent,f.title,t.depth+1 FROM note_folders f JOIN tree t ON f.parent=t.id
        ) SELECT id,parent,title FROM tree ORDER BY depth`,
    ).all(id) : [];
    const notes: Note[] = kind === "note"
        ? [{ id, folder: null }]
        : folders.flatMap(folder => database.query<Note, [string]>(
            "SELECT d.id,m.folder FROM note_membership m JOIN documents d ON d.id=m.doc WHERE m.folder=? AND d.deleted_at IS NULL",
        ).all(folder.id));
    const target = join(root, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`);
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const paths = new Map<string | null, string>([[null, target]]);
    const taken = new Map<string, Set<string>>();
    const names = (path: string): Set<string> => taken.get(path) ?? taken.set(path, new Set()).get(path)!;
    for (const folder of folders) {
        const parent = paths.get(folder.id === id ? null : folder.parent)!;
        const path = join(parent, fileName(folder.title, names(parent)));
        mkdirSync(path, { mode: 0o700 });
        paths.set(folder.id, path);
    }
    const read = database.query<{ title: string; text: string }, [string]>("SELECT title,text FROM documents WHERE id=? AND deleted_at IS NULL");
    for (const note of notes) {
        const document = read.get(note.id);
        if (!document) continue;
        const path = paths.get(note.folder)!;
        writeFileSync(join(path, `${fileName(document.title, names(path))}.md`), document.text, { flag: "wx", mode: 0o600 });
        remove(note.id);
        database.query("DELETE FROM note_pins WHERE id=?").run(note.id);
    }
    // Earlier deleted notes can still point at these folders.
    for (const folder of folders.reverse()) {
        database.query("DELETE FROM note_membership WHERE folder=?").run(folder.id);
        database.query("DELETE FROM note_pins WHERE id=?").run(folder.id);
        database.query("DELETE FROM note_folders WHERE id=?").run(folder.id);
    }
    return notes.map(note => note.id);
}

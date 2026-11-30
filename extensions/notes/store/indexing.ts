import type { Database } from "bun:sqlite";
import { indexSource, indexTitle, pruneDeletedIds } from "./refs.ts";

export const INDEX_BATCH_SIZE = 50;

export function indexNotesBatch(database: Database): boolean {
    const run = database.transaction(() => {
        let state = database.query<{ phase: string; cursor: number; failed: number }, []>("SELECT phase, cursor, failed FROM note_index_state LIMIT 1").get();
        if (!state) {
            database.exec("INSERT INTO note_index_state (phase, cursor) VALUES ('titles', 0)");
            state = { phase: "titles", cursor: 0, failed: 0 };
        }
        if (state.phase === "done" || state.phase === "incomplete") return false;
        const notes = database.query<{ seq: number; id: string; title: string }, [number, number]>(
            "SELECT seq, id, title FROM documents WHERE deleted_at IS NULL AND seq > ? ORDER BY seq LIMIT ?",
        ).all(state.cursor, INDEX_BATCH_SIZE);
        const text = database.query<{ text: string }, [string]>("SELECT text FROM documents WHERE id = ?");
        const indexNote = database.transaction((note: typeof notes[number]) => {
            if (state!.phase === "titles") {
                indexTitle(database, note.id, note.title);
            } else if (state!.phase === "refs") {
                indexSource(database, note.id, text.get(note.id)!.text, true);
            } else {
                database.exec("CREATE TEMP TABLE IF NOT EXISTS notes_ref_prune (doc TEXT PRIMARY KEY)");
                database.query("INSERT OR IGNORE INTO notes_ref_prune (doc) VALUES (?)").run(note.id);
                pruneDeletedIds(database, true);
            }
        });
        for (const note of notes) {
            try {
                indexNote(note);
            } catch (error) {
                console.error(`Notes indexing skipped ${note.id}:`, error);
                state.failed = 1;
                database.exec("UPDATE note_index_state SET failed = 1");
            }
            database.query("UPDATE note_index_state SET cursor = ?").run(note.seq);
        }
        if (notes.length < INDEX_BATCH_SIZE) {
            const next = state.phase === "titles" ? "refs" : state.phase === "refs" ? (state.failed ? "incomplete" : "prune") : (state.failed ? "incomplete" : "done");
            database.query("UPDATE note_index_state SET phase = ?, cursor = 0").run(next);
            return next !== "done" && next !== "incomplete";
        }
        return true;
    });
    return run.immediate();
}

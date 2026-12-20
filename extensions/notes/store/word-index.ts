import type { Database } from "bun:sqlite";

// Earlier versions kept a word index that nothing reads now; this removes it.
const WORD_INDEX_TRIGGERS = ["note_vector_insert", "note_vector_update"] as const;
const WORD_INDEX_TABLES = ["note_vector_terms", "note_vector_pending", "note_vector_version"] as const;
const WORD_INDEX_NAMES = [...WORD_INDEX_TRIGGERS, ...WORD_INDEX_TABLES];

export function dropWordIndex(database: Database): void {
    try {
        if (!hasWordIndex(database)) return;
        database.transaction(() => {
            for (const name of WORD_INDEX_TRIGGERS) database.exec(`DROP TRIGGER IF EXISTS ${name}`);
            for (const name of WORD_INDEX_TABLES) database.exec(`DROP TABLE IF EXISTS ${name}`);
        }).immediate();
    } catch (error) {
        console.error("Notes word index cleanup failed:", error);
    }
}

function hasWordIndex(database: Database): boolean {
    const placeholders = WORD_INDEX_NAMES.map(() => "?").join(",");
    const found = database
        .query<{ name: string }, string[]>(`SELECT name FROM sqlite_master WHERE name IN (${placeholders})`)
        .all(...WORD_INDEX_NAMES);
    return found.length > 0;
}

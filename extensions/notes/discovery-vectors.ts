import type { Database } from "bun:sqlite";

const stop = new Set(
    "a an and are as at be by for from has in is it of on or that the this to was were with".split(" "),
);

export function vectorWords(text: string): string[] {
    return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
        (word) => word.length > 1 && word.length <= 64 && !stop.has(word),
    );
}

export function installVectorIndex(db: Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS note_vector_terms(term TEXT, doc TEXT, weight REAL NOT NULL,PRIMARY KEY(term,doc));
        CREATE INDEX IF NOT EXISTS note_vector_doc ON note_vector_terms(doc);
        CREATE TABLE IF NOT EXISTS note_vector_pending(doc TEXT PRIMARY KEY);
        CREATE TRIGGER IF NOT EXISTS note_vector_insert AFTER INSERT ON documents BEGIN
            INSERT OR IGNORE INTO note_vector_pending VALUES(new.id);
        END;
        CREATE TRIGGER IF NOT EXISTS note_vector_update AFTER UPDATE OF title,text,deleted_at ON documents BEGIN
            INSERT OR IGNORE INTO note_vector_pending VALUES(new.id);
        END;
    `);
    db.transaction(() => {
        db.exec("CREATE TABLE IF NOT EXISTS note_vector_version(version INTEGER PRIMARY KEY)");
        if (db.query("INSERT OR IGNORE INTO note_vector_version VALUES(1)").run().changes) {
            db.exec("INSERT OR IGNORE INTO note_vector_pending SELECT id FROM documents WHERE deleted_at IS NULL");
        }
    }).immediate();
}

export function indexVectorBatch(db: Database): boolean {
    return db
        .transaction(() => {
            const batch = db.query<{ doc: string }, []>("SELECT doc FROM note_vector_pending LIMIT 8").all();
            for (const { doc } of batch) {
                const item = db
                    .query<
                        { title: string; text: string },
                        [string]
                    >("SELECT title,text FROM documents WHERE id=? AND deleted_at IS NULL")
                    .get(doc);
                db.query("DELETE FROM note_vector_terms WHERE doc=?").run(doc);
                if (item) {
                    const counts = new Map<string, number>();
                    for (const word of vectorWords(item.title + " " + item.title + " " + item.text))
                        counts.set(word, (counts.get(word) ?? 0) + 1);
                    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 128);
                    const norm = Math.hypot(...top.map(([, count]) => Math.sqrt(count)));
                    for (const [word, count] of top)
                        db.query("INSERT INTO note_vector_terms VALUES(?,?,?)").run(
                            word,
                            doc,
                            Math.sqrt(count) / norm,
                        );
                }
                db.query("DELETE FROM note_vector_pending WHERE doc=?").run(doc);
            }
            return batch.length === 8;
        })
        .immediate();
}

// Similarity uses the local corpus. Seed documents project query terms into related term dimensions.
export const vectorCandidates = `
    WITH seeds AS MATERIALIZED (
        SELECT doc,sum(weight) activation FROM note_vector_terms
        WHERE term IN (SELECT value FROM json_each(?)) GROUP BY doc ORDER BY activation DESC,doc LIMIT 32
    ), dimensions AS MATERIALIZED (
        SELECT term,sum(weight*activation) component FROM seeds JOIN note_vector_terms USING(doc)
        GROUP BY term ORDER BY component DESC,term LIMIT 64
    )
    SELECT doc,sum(component*weight) similarity FROM dimensions JOIN note_vector_terms USING(term) GROUP BY doc
`;

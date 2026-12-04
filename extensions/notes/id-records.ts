import type { Database } from "bun:sqlite";
import { liftIds } from "./core/ids.ts";
import type { MergeIdChanges } from "./core/merge3.ts";

export function recordNoteIds(
    database: Database,
    doc: string,
    rev: number,
    text: string,
    changes: Pick<MergeIdChanges, "aliases" | "deletedIds">,
): void {
    const upsert = database.query<null, [string, string, string, string | null, number]>(
        `INSERT INTO block_ids (doc, id, kind, target, rev) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (doc, id) DO UPDATE SET kind = excluded.kind, target = excluded.target, rev = excluded.rev
         WHERE block_ids.kind != excluded.kind OR block_ids.target IS NOT excluded.target`,
    );
    for (const alias of changes.aliases) upsert.run(doc, alias.id, "alias", alias.target, rev);
    for (const id of changes.deletedIds) upsert.run(doc, id, "deleted", null, rev);

    if (!text.includes("^") || !database.query<{ found: number }, [string]>(
        "SELECT 1 AS found FROM block_ids WHERE doc = ? LIMIT 1",
    ).get(doc)) return;
    const clear = database.query<null, [string, string]>("DELETE FROM block_ids WHERE doc = ? AND id = ?");
    for (const id of new Set(liftIds(text).ids.map((item) => item.id))) clear.run(doc, id);
}

export function recordRestoredNoteIds(database: Database, doc: string, rev: number, before: string, after: string): void {
    if (!before.includes("^") && !after.includes("^")) return;
    const previous = new Set(liftIds(before).ids.map((item) => item.id));
    const current = new Set(liftIds(after).ids.map((item) => item.id));
    const deletedIds = [...previous].filter((id) => !current.has(id));
    recordNoteIds(database, doc, rev, after, { aliases: [], deletedIds });
}

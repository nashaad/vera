import type { Database } from "bun:sqlite";
import { liftIds } from "../core/ids.ts";
import type { BrokenLinkCursor, BrokenLinkPage, BrokenNoteLink } from "../types.ts";
import { parseWikiLinks } from "./link-parse.ts";

export function titleKey(title: string): string {
    return title.normalize("NFC").toLowerCase();
}

export function indexTitle(database: Database, doc: string, title: string): void {
    database.query("INSERT INTO note_titles (doc, title_key) VALUES (?, ?) ON CONFLICT(doc) DO UPDATE SET title_key = excluded.title_key")
        .run(doc, titleKey(title));
}

export function resolveTitle(database: Database, title: string, blockId: string | null): { id: string } | undefined {
    const key = titleKey(title);
    const count = database.query<{ count: number }, [string]>(
        "SELECT count(*) AS count FROM note_titles WHERE title_key = ?",
    ).get(key)!.count;
    if (count === 0 || (count > 1 && blockId === null)) return undefined;
    if (count === 1) return database.query<{ id: string }, [string]>(
        "SELECT doc AS id FROM note_titles WHERE title_key = ? LIMIT 1",
    ).get(key) ?? undefined;
    const record = database.query<{ found: number }, [string, string]>("SELECT 1 AS found FROM block_ids WHERE doc = ? AND id = ?");
    const candidates = database.query<{ id: string; text: string }, [string]>(
        "SELECT documents.id, documents.text FROM note_titles JOIN documents ON documents.id = note_titles.doc WHERE note_titles.title_key = ? ORDER BY documents.id",
    );
    let match: { id: string } | undefined;
    for (const candidate of candidates.iterate(key)) {
        if (!liftIds(candidate.text).ids.some((item) => item.id === blockId) && !record.get(candidate.id, blockId!)) continue;
        if (match) return undefined;
        match = { id: candidate.id };
    }
    return match;
}

export function blockIdsChanged(before: string, after: string): boolean {
    const ids = (text: string) => [...new Set(liftIds(text).ids.map((item) => item.id))].sort().join("\0");
    return ids(before) !== ids(after);
}

function preparePruning(database: Database): void {
    database.exec("CREATE TEMP TABLE IF NOT EXISTS notes_ref_prune (doc TEXT PRIMARY KEY)");
}

export function indexSource(database: Database, doc: string, text: string): void {
    preparePruning(database);
    database.query("INSERT OR IGNORE INTO notes_ref_prune SELECT to_doc FROM refs WHERE from_doc = ?").run(doc);
    database.query(`INSERT OR IGNORE INTO notes_ref_prune
        SELECT title.doc FROM ref_targets target JOIN note_titles title ON title.title_key = target.target_title
        WHERE target.from_doc = ? AND target.to_id IS NOT NULL`).run(doc);
    database.query("INSERT OR IGNORE INTO notes_ref_prune (doc) VALUES (?)").run(doc);
    database.query("DELETE FROM ref_targets WHERE from_doc = ?").run(doc);
    const insertTarget = database.query<null, [string, string | null, number, number, string | null, string]>(
        "INSERT INTO ref_targets (from_doc, from_id, from_line, ordinal, to_id, target_title) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const insertRef = database.query<null, [number, string, string | null, number, number, string, string | null]>(
        "INSERT INTO refs (source_ref, from_doc, from_id, from_line, ordinal, to_doc, to_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    let ordinal = 0;
    for (const link of parseWikiLinks(text)) {
        const sourceRef = Number(insertTarget.run(doc, link.fromId, link.line, ordinal, link.blockId, titleKey(link.title)).lastInsertRowid);
        const target = resolveTitle(database, link.title, link.blockId);
        if (target) insertRef.run(sourceRef, doc, link.fromId, link.line, ordinal, target.id, link.blockId);
        ordinal++;
    }
}

export function refreshTitle(database: Database, title: string): void {
    preparePruning(database);
    const key = titleKey(title);
    database.query("INSERT OR IGNORE INTO notes_ref_prune SELECT doc FROM note_titles WHERE title_key = ?").run(key);
    database.query(`INSERT OR IGNORE INTO notes_ref_prune
        SELECT refs.to_doc FROM refs JOIN ref_targets ON ref_targets.id = refs.source_ref
        WHERE ref_targets.target_title = ?`).run(key);
    const rows = database.query<{
        id: number; from_doc: string; from_id: string | null; from_line: number; ordinal: number; to_id: string | null;
    }, [string]>("SELECT id, from_doc, from_id, from_line, ordinal, to_id FROM ref_targets WHERE target_title = ?");
    const upsert = database.query<null, [number, string, string | null, number, number, string, string | null]>(
        `INSERT INTO refs (source_ref, from_doc, from_id, from_line, ordinal, to_doc, to_id) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_ref) DO UPDATE SET to_doc = excluded.to_doc`,
    );
    const remove = database.query<null, [number]>("DELETE FROM refs WHERE source_ref = ?");
    for (const row of rows.iterate(key)) {
        const target = resolveTitle(database, title, row.to_id);
        if (target) upsert.run(row.id, row.from_doc, row.from_id, row.from_line, row.ordinal, target.id, row.to_id);
        else remove.run(row.id);
    }
}

export function reindexRefs(database: Database): void {
    const notes = database.query<{ seq: number; id: string; text: string }, [number]>(
        "SELECT seq, id, text FROM documents WHERE deleted_at IS NULL AND seq > ? ORDER BY seq LIMIT 1",
    );
    let seq = 0;
    for (;;) {
        const note = notes.get(seq);
        if (!note) break;
        indexSource(database, note.id, note.text);
        seq = note.seq;
    }
}

interface BrokenRow extends BrokenNoteLink {
    readonly fromLine: number;
    readonly ordinal: number;
}

const BROKEN_COLUMNS = `refs.from_doc AS fromDoc, refs.from_id AS fromId, refs.to_doc AS toDoc,
    refs.to_id AS toId, refs.from_line AS fromLine, refs.ordinal AS ordinal`;
const BROKEN_ORDER = "refs.from_doc, refs.from_line, refs.ordinal";

function brokenEntry(row: BrokenRow): BrokenNoteLink {
    return { fromDoc: row.fromDoc, fromId: row.fromId, toDoc: row.toDoc, toId: row.toId };
}

export function brokenLinks(database: Database, doc: string, ids: readonly string[]): { links: BrokenNoteLink[]; total: number } {
    if (ids.length === 0) return { links: [], total: 0 };
    const cte = `WITH RECURSIVE broken_ids(id) AS (
        SELECT value FROM json_each(?2)
        UNION
        SELECT block_ids.id FROM block_ids JOIN broken_ids ON block_ids.target = broken_ids.id
        WHERE block_ids.doc = ?1 AND block_ids.kind = 'alias'
    )`;
    const filter = "FROM refs WHERE refs.to_doc = ?1 AND refs.to_id IN (SELECT id FROM broken_ids)";
    const args: [string, string] = [doc, JSON.stringify(ids)];
    const rows = database.query<BrokenRow, [string, string]>(
        `${cte} SELECT ${BROKEN_COLUMNS} ${filter} ORDER BY ${BROKEN_ORDER} LIMIT 50`,
    ).all(...args);
    const total = database.query<{ count: number }, [string, string]>(`${cte} SELECT count(*) AS count ${filter}`).get(...args)!.count;
    return { links: rows.map(brokenEntry), total };
}

export function listBrokenLinks(database: Database, doc: string, options: { after?: BrokenLinkCursor; limit?: number } = {}): BrokenLinkPage {
    const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 50) || 50));
    const after = options.after;
    const rows = database.query<BrokenRow, [string, string | null, number | null, number | null, number]>(`
        WITH RECURSIVE broken_ids(id) AS (
            SELECT id FROM block_ids WHERE doc = ?1 AND kind = 'deleted'
            UNION
            SELECT block_ids.id FROM block_ids JOIN broken_ids ON block_ids.target = broken_ids.id
            WHERE block_ids.doc = ?1 AND block_ids.kind = 'alias'
        )
        SELECT ${BROKEN_COLUMNS} FROM refs
        WHERE refs.to_doc = ?1 AND refs.to_id IN (SELECT id FROM broken_ids) AND (
            ?2 IS NULL OR refs.from_doc > ?2 OR
            (refs.from_doc = ?2 AND refs.from_line > ?3) OR
            (refs.from_doc = ?2 AND refs.from_line = ?3 AND refs.ordinal > ?4)
        )
        ORDER BY ${BROKEN_ORDER} LIMIT ?5
    `).all(doc, after?.fromDoc ?? null, after?.fromLine ?? null, after?.ordinal ?? null, limit + 1);
    const selected = rows.slice(0, limit);
    const last = selected.at(-1);
    return {
        broken_links: selected.map(brokenEntry),
        next_cursor: rows.length > limit && last ? { fromDoc: last.fromDoc, fromLine: last.fromLine, ordinal: last.ordinal } : null,
    };
}

export function pruneDeletedIds(database: Database): void {
    preparePruning(database);
    database.exec(`WITH RECURSIVE referenced(doc, id) AS (
        SELECT to_doc, to_id FROM refs WHERE to_id IS NOT NULL AND to_doc IN (SELECT doc FROM notes_ref_prune)
        UNION
        SELECT title.doc, target.to_id FROM ref_targets target
        JOIN note_titles title ON title.title_key = target.target_title
        WHERE target.to_id IS NOT NULL AND title.doc IN (SELECT doc FROM notes_ref_prune)
        UNION
        SELECT referenced.doc, block_ids.target FROM referenced
        JOIN block_ids ON block_ids.doc = referenced.doc AND block_ids.id = referenced.id
        WHERE block_ids.kind = 'alias' AND block_ids.target IS NOT NULL
    )
    DELETE FROM block_ids WHERE kind = 'deleted' AND doc IN (SELECT doc FROM notes_ref_prune) AND NOT EXISTS (
        SELECT 1 FROM referenced WHERE referenced.doc = block_ids.doc AND referenced.id = block_ids.id
    )`);
    database.exec("DELETE FROM notes_ref_prune");
}

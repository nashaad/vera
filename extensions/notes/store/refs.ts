import type { Database } from "bun:sqlite";
import { liftIds } from "../core/ids.ts";
import type { BrokenLinkCursor, BrokenLinkPage, BrokenNoteLink } from "../types.ts";
import { escapeWikiTitle } from "../link-target.ts";
import { encodeTablePipes } from "@corvines/markdown-editor/table";
import { parseWikiLinks } from "./link-parse.ts";

export function titleKey(title: string): string {
    return title.normalize("NFC").toLowerCase();
}

export function indexTitle(database: Database, doc: string, title: string): void {
    database.query("INSERT INTO note_titles (doc, title_key) VALUES (?, ?) ON CONFLICT(doc) DO UPDATE SET title_key = excluded.title_key")
        .run(doc, titleKey(title));
}

function titleIndexComplete(database: Database): boolean {
    const state = database.query<{ phase: string; failed: number }, []>(
        "SELECT phase, failed FROM note_index_state LIMIT 1",
    ).get();
    return !!state && state.phase !== "titles" && state.phase !== "incomplete" && !state.failed;
}

export function* titleCandidates(database: Database, title: string): Generator<{ id: string }> {
    const key = titleKey(title);
    if (titleIndexComplete(database)) {
        const rows = database.query<{ id: string }, [string]>(
            "SELECT documents.id FROM note_titles JOIN documents ON documents.id = note_titles.doc WHERE note_titles.title_key = ? AND documents.deleted_at IS NULL ORDER BY documents.id",
        );
        yield* rows.iterate(key);
    } else {
        const rows = database.query<{ id: string; title: string }, []>(
            "SELECT id, title FROM documents WHERE deleted_at IS NULL ORDER BY id",
        );
        for (const row of rows.iterate()) if (titleKey(row.title) === key) yield { id: row.id };
    }
}

export function countTitles(database: Database, title: string): number {
    if (titleIndexComplete(database)) {
        return database.query<{ count: number }, [string]>(
            "SELECT count(*) AS count FROM note_titles WHERE title_key = ?",
        ).get(titleKey(title))!.count;
    }
    let count = 0;
    for (const _candidate of titleCandidates(database, title)) count++;
    return count;
}

export function resolveTitle(database: Database, title: string, blockId: string | null): { id: string } | undefined {
    const candidates = titleCandidates(database, title);
    try {
        const first = candidates.next();
        if (first.done) return undefined;
        const second = candidates.next();
        if (second.done) return first.value;
        if (blockId === null) return undefined;
        const record = database.query<{ found: number }, [string, string]>("SELECT 1 AS found FROM block_ids WHERE doc = ? AND id = ?");
        const text = database.query<{ text: string }, [string]>("SELECT text FROM documents WHERE id = ?");
        let match: { id: string } | undefined;
        for (const candidate of [first.value, second.value]) {
            if (!record.get(candidate.id, blockId) && !liftIds(text.get(candidate.id)!.text).ids.some((item) => item.id === blockId)) continue;
            if (match) return undefined;
            match = candidate;
        }
        for (const candidate of candidates) {
            if (!record.get(candidate.id, blockId) && !liftIds(text.get(candidate.id)!.text).ids.some((item) => item.id === blockId)) continue;
            if (match) return undefined;
            match = candidate;
        }
        return match;
    } finally {
        candidates.return(undefined);
    }
}

export function suggestTitles(database: Database, query: string, limit: number): { id: string; title: string }[] {
    const key = titleKey(query);
    return database.query<{ id: string; title: string }, [string, string, number]>(
        `SELECT documents.id AS id, documents.title AS title
         FROM note_titles JOIN documents ON documents.id = note_titles.doc
         WHERE note_titles.title_key >= ?1 AND note_titles.title_key < ?2 AND documents.deleted_at IS NULL
         ORDER BY note_titles.title_key, documents.id LIMIT ?3`,
    ).all(key, `${key}\uffff`, limit);
}

export function countLinkingNotes(database: Database, doc: string): number {
    return database.query<{ count: number }, [string]>(
        `SELECT count(DISTINCT documents.id) AS count FROM refs JOIN documents ON documents.id = refs.from_doc
         WHERE refs.to_doc = ? AND documents.deleted_at IS NULL`,
    ).get(doc)!.count;
}

export function blockIdsChanged(before: string, after: string): boolean {
    const ids = (text: string) => [...new Set(liftIds(text).ids.map((item) => item.id))].sort().join("\0");
    return ids(before) !== ids(after);
}

function preparePruning(database: Database): void {
    database.exec("CREATE TEMP TABLE IF NOT EXISTS notes_ref_prune (doc TEXT PRIMARY KEY)");
}

export function indexSource(database: Database, doc: string, text: string, reconcile = false): void {
    preparePruning(database);
    database.query("INSERT OR IGNORE INTO notes_ref_prune SELECT to_doc FROM refs WHERE from_doc = ?").run(doc);
    database.query(`INSERT OR IGNORE INTO notes_ref_prune
        SELECT title.doc FROM ref_targets target JOIN note_titles title ON title.title_key = target.target_title
        WHERE target.from_doc = ? AND target.to_id IS NOT NULL`).run(doc);
    database.query("INSERT OR IGNORE INTO notes_ref_prune (doc) VALUES (?)").run(doc);
    const existing = database.query<{ id: number; from_id: string | null; from_line: number; ordinal: number; to_id: string | null; target_title: string }, [string]>(
        "SELECT id, from_id, from_line, ordinal, to_id, target_title FROM ref_targets WHERE from_doc = ? ORDER BY ordinal",
    ).all(doc);
    const remove = database.query<null, [number]>("DELETE FROM ref_targets WHERE id = ?");
    const insertTarget = database.query<null, [string, string | null, number, number, string | null, string]>(
        "INSERT INTO ref_targets (from_doc, from_id, from_line, ordinal, to_id, target_title) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const insertRef = database.query<null, [number, string, string | null, number, number, string, string | null]>(
        "INSERT INTO refs (source_ref, from_doc, from_id, from_line, ordinal, to_doc, to_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    let ordinal = 0;
    for (const link of parseWikiLinks(text)) {
        const old = existing[ordinal];
        const key = titleKey(link.title);
        if (!old || old.ordinal !== ordinal || old.from_id !== link.fromId || old.from_line !== link.line
            || old.to_id !== link.blockId || old.target_title !== key) {
            if (old) remove.run(old.id);
            const sourceRef = Number(insertTarget.run(doc, link.fromId, link.line, ordinal, link.blockId, key).lastInsertRowid);
            const target = resolveTitle(database, link.title, link.blockId);
            if (target) insertRef.run(sourceRef, doc, link.fromId, link.line, ordinal, target.id, link.blockId);
        } else if (reconcile) {
            const target = resolveTitle(database, link.title, link.blockId);
            if (target) {
                database.query(`INSERT INTO refs (source_ref, from_doc, from_id, from_line, ordinal, to_doc, to_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_ref) DO UPDATE SET to_doc = excluded.to_doc
                    WHERE refs.to_doc IS NOT excluded.to_doc`).run(old.id, doc, link.fromId, link.line, ordinal, target.id, link.blockId);
            } else {
                database.query("DELETE FROM refs WHERE source_ref = ?").run(old.id);
            }
        }
        ordinal++;
    }
    for (const old of existing.slice(ordinal)) remove.run(old.id);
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
         ON CONFLICT(source_ref) DO UPDATE SET to_doc = excluded.to_doc WHERE refs.to_doc IS NOT excluded.to_doc`,
    );
    const remove = database.query<null, [number]>("DELETE FROM refs WHERE source_ref = ?");
    for (const row of rows.iterate(key)) {
        const target = resolveTitle(database, title, row.to_id);
        if (target) upsert.run(row.id, row.from_doc, row.from_id, row.from_line, row.ordinal, target.id, row.to_id);
        else remove.run(row.id);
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

export function pruneDeletedIds(database: Database, _force = false): void {
    preparePruning(database);
    const state = database.query<{ phase: string; failed: number }, []>("SELECT phase, failed FROM note_index_state LIMIT 1").get();
    if (!state || state.failed || (state.phase !== "prune" && state.phase !== "done")) {
        database.exec("DELETE FROM notes_ref_prune");
        return;
    }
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
    DELETE FROM block_ids WHERE doc IN (SELECT doc FROM notes_ref_prune) AND NOT EXISTS (
        SELECT 1 FROM referenced WHERE referenced.doc = block_ids.doc AND referenced.id = block_ids.id
    )`);
    database.exec("DELETE FROM notes_ref_prune");
}

// The notes whose refs rows point at `doc`, each with the ordinals of those links, other notes first.
export function linkingSources(database: Database, doc: string): Map<string, Set<number>> {
    const rows = database.query<{ from_doc: string; ordinal: number }, [string]>(
        `SELECT refs.from_doc, refs.ordinal FROM refs JOIN documents ON documents.id = refs.from_doc
         WHERE refs.to_doc = ? AND documents.deleted_at IS NULL ORDER BY refs.from_doc, refs.ordinal`,
    ).all(doc);
    const sources = new Map<string, Set<number>>();
    for (const row of rows) {
        const ordinals = sources.get(row.from_doc) ?? new Set<number>();
        ordinals.add(row.ordinal);
        sources.set(row.from_doc, ordinals);
    }
    return sources;
}

// Replaces the title of the links at `ordinals` that still carry the old title. Returns the same text when none changed.
export function retitleLinks(text: string, ordinals: ReadonlySet<number>, oldTitle: string, newTitle: string): string {
    const oldKey = titleKey(oldTitle);
    let result = "";
    let position = 0;
    let ordinal = 0;
    parseWikiLinks(text, (link, _blockIdStart, span) => {
        const index = ordinal++;
        if (!ordinals.has(index) || titleKey(link.title) !== oldKey) return;
        const escaped = escapeWikiTitle(newTitle);
        result += text.slice(position, span.start) + (span.inTableCell ? encodeTablePipes(escaped) : escaped);
        position = span.end;
    });
    return position === 0 ? text : result + text.slice(position);
}

import type { Database } from "bun:sqlite";
import { NotesRefusal } from "./refusal.ts";
import { LINK_INDEX_EXPORT_MESSAGE, blockMetadataBodyStart, insertBlockMetadata, type BlockMetadata } from "../block-frontmatter.ts";
import { liftIds } from "../core/ids.ts";
import { MAX_NOTE_BYTES } from "../limits.ts";
import { parseWikiLinks } from "./link-parse.ts";
import { resolveTitle, titleKey } from "./refs.ts";

interface BlockRecord {
    readonly id: string;
    readonly kind: "alias" | "deleted";
    readonly target: string | null;
    readonly rev: number | null;
}

export function checkBlockExport(database: Database, doc: string): boolean {
    const state = database.query<{ phase: string; failed: number }, []>("SELECT phase, failed FROM note_index_state LIMIT 1").get();
    const indexed = !!state && !state.failed && (state.phase === "prune" || state.phase === "done");
    if (!indexed && database.query<{ found: number }, [string]>(
        "SELECT 1 AS found FROM block_ids WHERE doc = ? AND kind = 'deleted' LIMIT 1",
    ).get(doc)) throw new NotesRefusal(LINK_INDEX_EXPORT_MESSAGE, 409);
    return indexed;
}

export function exportBlockText(database: Database, doc: string, text: string): string {
    const metadata: { aliases: { id: string; target: string }[]; deleted: { id: string; rev: number | null }[] } = {
        aliases: [], deleted: [],
    };
    let metadataBytes = 0;
    const indexed = checkBlockExport(database, doc);
    const rows = database.query<BlockRecord, [string]>(`
        WITH RECURSIVE referenced(id) AS (
            SELECT to_id FROM refs WHERE to_doc = ?1 AND to_id IS NOT NULL
            UNION
            SELECT block_ids.target FROM block_ids JOIN referenced ON block_ids.id = referenced.id
            WHERE block_ids.doc = ?1 AND block_ids.kind = 'alias' AND block_ids.target IS NOT NULL
        )
        SELECT id, kind, target, rev FROM block_ids
        WHERE doc = ?1 AND (kind = 'alias' OR id IN (SELECT id FROM referenced))
        ORDER BY id
    `);
    for (const row of rows.iterate(doc)) {
        if (row.kind === "alias" && row.target !== null) {
            metadataBytes += Buffer.byteLength(JSON.stringify(`${row.id} = ${row.target}`)) + 1;
            metadata.aliases.push({ id: row.id, target: row.target });
        } else if (row.kind === "deleted") {
            metadataBytes += Buffer.byteLength(JSON.stringify(row.rev === null ? row.id : `${row.id} rev ${row.rev}`)) + 1;
            metadata.deleted.push({ id: row.id, rev: row.rev });
        }
        if (metadataBytes > MAX_NOTE_BYTES) throw new NotesRefusal("invalid note text size", 413);
    }
    const aliases = new Map<string, string>();
    if (indexed) {
        const targets = database.query<{ title: string; id: string; doc: string }, [string]>(`
            SELECT target.target_title AS title, refs.to_id AS id, refs.to_doc AS doc
            FROM refs JOIN ref_targets target ON target.id = refs.source_ref
            JOIN block_ids ON block_ids.doc = refs.to_doc AND block_ids.id = refs.to_id AND block_ids.kind = 'alias'
            WHERE refs.from_doc = ?
        `);
        for (const target of targets.iterate(doc)) aliases.set(JSON.stringify([target.title, target.id]), target.doc);
    }
    const liveDocuments = new Map<string, Set<string>>();
    let liveCount = 0;
    const documentText = database.query<{ text: string }, [string]>("SELECT text FROM documents WHERE id = ? AND deleted_at IS NULL");
    const historical = database.query<{ kind: string; target: string | null }, [string, string]>(
        "SELECT kind, target FROM block_ids WHERE doc = ? AND id = ?",
    );
    const liveIds = (id: string): Set<string> => {
        let live = liveDocuments.get(id);
        if (live) {
            liveDocuments.delete(id);
            liveDocuments.set(id, live);
            return live;
        }
        const target = documentText.get(id);
        live = new Set(target ? liftIds(target.text).ids.filter(item => !item.leftover).map(item => item.id) : []);
        while (liveDocuments.size && (liveDocuments.size >= 4 || liveCount + live.size > 40_000)) {
            const oldest = liveDocuments.keys().next().value!;
            liveCount -= liveDocuments.get(oldest)!.size;
            liveDocuments.delete(oldest);
        }
        liveDocuments.set(id, live);
        liveCount += live.size;
        return live;
    };
    const resolveAlias = (targetDoc: string, id: string): string | null => {
        const live = liveIds(targetDoc);
        const seen = new Set<string>();
        let current = id;
        while (!seen.has(current)) {
            seen.add(current);
            if (live.has(current)) return current;
            const row = historical.get(targetDoc, current);
            if (row?.kind !== "alias" || row.target === null) break;
            current = row.target;
        }
        return null;
    };
    const bodyStart = blockMetadataBodyStart(text);
    const body = text.slice(bodyStart);
    const parts: string[] = [];
    const cache = new Map<string, string | null>();
    let outputBytes = Buffer.byteLength(text);
    let remainingBytes = Buffer.byteLength(body);
    let offset = 0;
    parseWikiLinks(body, (link, start) => {
        if (link.blockId === null || start === null) return;
        const key = JSON.stringify([titleKey(link.title), link.blockId]);
        const targetDoc = indexed ? aliases.get(key) : resolveTitle(database, link.title, link.blockId)?.id;
        if (!targetDoc) return;
        let kept = cache.get(key);
        if (kept === undefined) {
            kept = resolveAlias(targetDoc, link.blockId);
            if (cache.size >= 2048) cache.delete(cache.keys().next().value!);
            cache.set(key, kept);
        }
        if (kept === null || kept === link.blockId) return;
        const unchanged = body.slice(offset, start);
        remainingBytes -= Buffer.byteLength(unchanged) + link.blockId.length;
        outputBytes += kept.length - link.blockId.length;
        if (outputBytes - remainingBytes > MAX_NOTE_BYTES) throw new NotesRefusal("invalid note text size", 413);
        parts.push(unchanged, kept);
        offset = start + link.blockId.length;
    });
    if (outputBytes > MAX_NOTE_BYTES) throw new NotesRefusal("invalid note text size", 413);
    const rewritten = parts.length ? text.slice(0, bodyStart) + parts.join("") + body.slice(offset) : text;
    return insertBlockMetadata(rewritten, metadata satisfies BlockMetadata);
}

import type { Database } from "bun:sqlite";
import { BLOCK_ALIASES_KEY, DELETED_BLOCKS_KEY, extractBlockMetadata, type BlockMetadata } from "../block-frontmatter.ts";
import { liftIds } from "../core/ids.ts";

interface HistoricalBlock {
    kind: string;
    target: string | null;
    rev: number | null;
}

export interface PreparedBlockImport {
    text: string;
    metadata: BlockMetadata;
    warnings: string[];
}

export function prepareBlockImport(database: Database, existingDocId: string | undefined, originalText: string): PreparedBlockImport {
    const parsed = extractBlockMetadata(originalText);
    const preserve = new Set<"aliases" | "deleted">();
    const warnings = parsed.malformed.map((key) => `Could not import malformed ${key} metadata.`);
    const live = new Set(liftIds(parsed.text).ids.map((item) => item.id));
    if (existingDocId !== undefined) {
        const document = database.query<{ text: string }, [string]>("SELECT text FROM documents WHERE id = ?").get(existingDocId);
        if (document) for (const item of liftIds(document.text).ids) live.add(item.id);
    }
    const lookup = database.query<HistoricalBlock, [string, string]>(
        "SELECT kind, target, rev FROM block_ids WHERE doc = ? AND id = ?",
    );
    const historical = (id: string): HistoricalBlock | undefined => existingDocId === undefined ? undefined : lookup.get(existingDocId, id) ?? undefined;
    const aliases = new Map<string, string>();
    const deleted = new Set<string>();
    for (const alias of parsed.metadata.aliases) {
        if (aliases.has(alias.id) || alias.id === alias.target || live.has(alias.id)) preserve.add("aliases");
        aliases.set(alias.id, alias.target);
        const row = historical(alias.id);
        if (row && (row.kind !== "alias" || row.target !== alias.target)) preserve.add("aliases");
    }
    for (const item of parsed.metadata.deleted) {
        if (deleted.has(item.id) || live.has(item.id)) preserve.add("deleted");
        deleted.add(item.id);
        const row = historical(item.id);
        if (row && (row.kind !== "deleted" || row.rev !== null)) preserve.add("deleted");
        if (aliases.has(item.id)) {
            preserve.add("aliases");
            preserve.add("deleted");
        }
    }
    const checked = new Set<string>();
    for (const id of aliases.keys()) {
        if (preserve.has("aliases")) break;
        const seen = new Set<string>();
        let current: string | undefined = id;
        while (current !== undefined && !checked.has(current)) {
            if (seen.has(current)) {
                preserve.add("aliases");
                break;
            }
            seen.add(current);
            const row = historical(current);
            current = row ? (row.kind === "alias" ? row.target ?? undefined : undefined) : aliases.get(current);
        }
        for (const visited of seen) checked.add(visited);
    }
    for (;;) {
        const count = preserve.size;
        const retainedText = extractBlockMetadata(originalText, { preserve: [...preserve] }).text;
        const retainedLive = new Set(liftIds(retainedText).ids.map((item) => item.id));
        for (const alias of parsed.metadata.aliases) if (retainedLive.has(alias.id)) preserve.add("aliases");
        for (const item of parsed.metadata.deleted) if (retainedLive.has(item.id)) preserve.add("deleted");
        if (preserve.size === count) break;
    }
    for (const field of preserve) {
        const key = field === "aliases" ? BLOCK_ALIASES_KEY : DELETED_BLOCKS_KEY;
        warnings.push(`Could not import conflicting ${key} metadata.`);
    }
    const result = preserve.size ? extractBlockMetadata(originalText, { preserve: [...preserve] }) : parsed;
    return { text: result.text, metadata: result.metadata, warnings };
}

export function insertBlockImport(database: Database, docId: string, metadata: BlockMetadata): void {
    const insert = database.query<null, [string, string, string, string | null]>(
        "INSERT OR IGNORE INTO block_ids (doc, id, kind, target, rev) VALUES (?, ?, ?, ?, NULL)",
    );
    for (const alias of metadata.aliases) insert.run(docId, alias.id, "alias", alias.target);
    for (const item of metadata.deleted) insert.run(docId, item.id, "deleted", null);
}

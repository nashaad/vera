import { readAuthor } from "./author.ts";
import { ArcStoreError } from "./errors.ts";
import type { Context } from "./internal.ts";
import { requireKey, resolveKey } from "./ids.ts";
import { sequenceCursor, sequencePage } from "./sequence.ts";
import type { AuthorKind, BodyVersion, BodyVersionSummary, CursorPageOptions, Page } from "./types.ts";

interface VersionRow {
    version: number;
    created_at: string;
    author_kind: AuthorKind | null;
    author_session_id: string | null;
}

interface VersionBodyRow extends VersionRow {
    body: string;
}

export function listBodyVersions(context: Context, ref: string, options: CursorPageOptions = {}): Page<BodyVersionSummary> {
    const key = requireKey(context, ref);
    const page = sequencePage(options, `body_versions:${key}`);
    const rows = context.db.query<VersionRow, [number, number, number]>(
        "SELECT version, created_at, author_kind, author_session_id FROM body_versions WHERE task_id = ? AND version > ? ORDER BY version LIMIT ?",
    ).all(key, page.after, page.limit + 1);
    const more = rows.length > page.limit;
    const last = rows[Math.min(rows.length, page.limit) - 1];
    return {
        items: rows.slice(0, page.limit).map(row => ({ version: row.version, createdAt: row.created_at,
            author: readAuthor(row.author_kind, row.author_session_id) })),
        nextCursor: more && last ? sequenceCursor(page, last.version) : null,
    };
}

export function getBodyVersion(context: Context, ref: string, version: number): BodyVersion | null {
    if (!Number.isSafeInteger(version) || version < 1) throw new ArcStoreError("invalid_request", "Invalid body version");
    const key = resolveKey(context, ref);
    if (key === null) return null;
    const row = context.db.query<VersionBodyRow, [number, number]>(
        "SELECT version, body, created_at, author_kind, author_session_id FROM body_versions WHERE task_id = ? AND version = ?",
    ).get(key, version);
    return row ? { version: row.version, body: row.body, createdAt: row.created_at,
        author: readAuthor(row.author_kind, row.author_session_id) } : null;
}

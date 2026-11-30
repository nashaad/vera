import { ArcStoreError } from "./errors.ts";
import type { ImportSource } from "./import-source.ts";
import type { Context } from "./internal.ts";
import { text } from "./internal.ts";

interface SourceAnchor {
    id: string;
    created_at: string;
}

interface StoredAnchor {
    issue_id: string;
    created_at: string;
}

function describe(anchor: SourceAnchor | null): string {
    return anchor ? `${anchor.id} at ${anchor.created_at}` : "an empty source";
}

export function bindLegacySource(context: Context, source: ImportSource): void {
    const candidate = source.query<SourceAnchor, []>("SELECT id, created_at FROM issues ORDER BY id LIMIT 1").get();
    if (!candidate) throw new ArcStoreError("invalid_request", "Cannot identify an empty Arc source");
    text(candidate.id, "source identity", true);
    text(candidate.created_at, "source identity time", true);
    const stored = context.db.query<StoredAnchor, [string]>(
        "SELECT issue_id, created_at FROM legacy_import_sources WHERE place = ?",
    ).get(context.place);
    const sourceIssue = source.query<SourceAnchor, [string]>("SELECT id, created_at FROM issues WHERE id = ?");
    if (stored) {
        const current = sourceIssue.get(stored.issue_id);
        if (!current || current.created_at !== stored.created_at) {
            throw new ArcStoreError("conflict", `Arc source mismatch: expected ${stored.issue_id} at ${stored.created_at}, got ${describe(candidate)}`);
        }
        return;
    }
    const existing = context.db.query<SourceAnchor, []>(
        `SELECT a.old_id AS id, json_extract(t.legacy, '$.created_at') AS created_at
         FROM aliases a JOIN tasks t ON t.id = a.task_id
         WHERE json_valid(t.legacy) ORDER BY a.old_id LIMIT 1`,
    ).get();
    if (existing) {
        const current = sourceIssue.get(existing.id);
        if (!current || current.created_at !== existing.created_at) {
            throw new ArcStoreError("conflict", `Arc source mismatch: expected ${describe(existing)}, got ${describe(candidate)}`);
        }
    }
    context.db.query("INSERT INTO legacy_import_sources (place, issue_id, created_at) VALUES (?, ?, ?)")
        .run(context.place, candidate.id, candidate.created_at);
}

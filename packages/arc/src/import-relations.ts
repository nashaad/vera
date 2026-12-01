import { ArcStoreError } from "./errors.ts";
import type { ImportSource } from "./import-source.ts";
import { checkFieldCap } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { text, timestamp } from "./internal.ts";
import { skipImport } from "./import-counts.ts";
import type { ImportResult } from "./types.ts";

interface LegacyDependency {
    issue_id: string;
    depends_on_id: string;
    created_at: string;
}

interface LegacyEntry {
    id: number;
    issue_id: string;
    node_id: string;
    session: string;
    kind: string;
    comment_kind: string;
    message: string;
    created_at: string;
}

interface TaskKey {
    task_id: number;
}

export function importLegacyRelations(context: Context, source: ImportSource, result: ImportResult): void {
    const taskKey = context.db.query<TaskKey, [string, string]>(
        "SELECT a.task_id FROM aliases a JOIN tasks t ON t.id = a.task_id WHERE a.old_id = ? AND t.place = ?",
    );
    const edgeExists = context.db.query("SELECT 1 FROM task_dependencies WHERE task_id = ? AND dependency_id = ?");
    const hasCycle = context.db.query(
        `WITH RECURSIVE reachable(id) AS (
            SELECT dependency_id FROM task_dependencies WHERE task_id = ?
            UNION SELECT d.dependency_id FROM task_dependencies d JOIN reachable r ON d.task_id = r.id
        ) SELECT 1 FROM reachable WHERE id = ? LIMIT 1`,
    );
    const insertEdge = context.db.query(
        "INSERT INTO task_dependencies (task_id, dependency_id, created_at, legacy) VALUES (?, ?, ?, ?)",
    );
    const dependencies = source.query<LegacyDependency, []>(
        "SELECT issue_id, depends_on_id, created_at FROM issue_deps ORDER BY issue_id, depends_on_id",
    );
    for (const old of dependencies.iterate()) {
        const issue = text(old.issue_id, "source dependency issue", true);
        const dependency = text(old.depends_on_id, "source dependency target", true);
        const task = taskKey.get(issue, context.place)?.task_id;
        const target = taskKey.get(dependency, context.place)?.task_id;
        if (task === undefined || target === undefined) {
            skipImport(result.dependencies, task === undefined ? "missing_issue" : "missing_dependency");
            continue;
        }
        if (edgeExists.get(task, target)) {
            skipImport(result.dependencies, "already_present");
            continue;
        }
        if (task === target || hasCycle.get(target, task)) {
            skipImport(result.dependencies, "cycle");
            continue;
        }
        insertEdge.run(task, target, timestamp(old.created_at, "source dependency time"), JSON.stringify(old));
        result.dependencies.imported++;
    }
    const kinds = new Set(["comment", "block", "unblock", "close", "edit"]);
    const commentKinds = new Set(["", "decided", "accepted", "sent_back", "finding", "status"]);
    const knownEntry = context.db.query(
        "SELECT 1 FROM comments WHERE json_valid(legacy) AND json_extract(legacy, '$.id') = ? LIMIT 1",
    );
    const insertEntry = context.db.query(
        `INSERT INTO comments (task_id, kind, comment_kind, body, created_at, author_kind, author_session_id, legacy)
         VALUES (?, ?, ?, ?, ?, 'import', NULL, ?)`,
    );
    const entries = source.query<LegacyEntry, []>(
        "SELECT id, issue_id, node_id, session, kind, comment_kind, message, created_at FROM board_entries ORDER BY id",
    );
    for (const old of entries.iterate()) {
        if (!Number.isSafeInteger(old.id) || old.id < 1) throw new ArcStoreError("invalid_request", `Invalid source board entry ID: ${old.id}`);
        const kind = text(old.kind, "source board entry kind", true);
        const commentKind = text(old.comment_kind, "source comment kind");
        if (!kinds.has(kind)) {
            skipImport(result.comments, `kind:${kind}`);
            continue;
        }
        if (!commentKinds.has(commentKind) || (kind !== "comment" && commentKind !== "")) {
            skipImport(result.comments, `comment_kind:${commentKind}`);
            continue;
        }
        const issue = text(old.issue_id, "source board issue", true);
        const task = taskKey.get(issue, context.place)?.task_id;
        if (task === undefined) {
            skipImport(result.comments, "missing_issue");
            continue;
        }
        if (knownEntry.get(old.id)) {
            skipImport(result.comments, "already_imported");
            continue;
        }
        const body = text(old.message, "source board entry");
        checkFieldCap("comment", body, `board entry ${old.id} (${issue})`);
        const node = text(old.node_id, "source board author");
        const session = text(old.session, "source board session");
        const created = timestamp(old.created_at, "source board time");
        const legacy = JSON.stringify({ id: old.id, issue_id: issue, node_id: node, session, created_at: old.created_at });
        insertEntry.run(task, kind, commentKind, body, created, legacy);
        result.comments.imported++;
    }
}

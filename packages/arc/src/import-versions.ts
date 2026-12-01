import { ArcStoreError } from "./errors.ts";
import type { ImportSource } from "./import-source.ts";
import { checkFieldCap } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { text, timestamp } from "./internal.ts";
import { skipImport } from "./import-counts.ts";
import type { ImportResult } from "./types.ts";

interface LegacyVersion {
    version: number;
    body: string;
    node_id: string;
    session: string;
    created_at: string;
}

interface CurrentTask {
    body: string;
    updated_at: string;
}

export function importLegacyVersions(context: Context, source: ImportSource, taskId: number, oldId: string, result: ImportResult): void {
    const task = context.db.query<CurrentTask, [number]>("SELECT body, updated_at FROM tasks WHERE id = ?").get(taskId);
    if (!task) throw new ArcStoreError("not_found", `Imported task not found: ${oldId}`);
    const versions = source.query<LegacyVersion, [string]>(
        "SELECT version, body, node_id, session, created_at FROM body_versions WHERE issue_id = ? ORDER BY version",
    );
    const count = source.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM body_versions WHERE issue_id = ?").get(oldId)!.n;
    if (count === 0) {
        context.db.query(
            `INSERT OR IGNORE INTO legacy_import_empty_histories (task_id)
             SELECT ? WHERE NOT EXISTS (
                 SELECT 1 FROM body_versions WHERE task_id = ? AND json_valid(legacy)
                 AND json_extract(legacy, '$.version') IS NOT NULL
             )`,
        ).run(taskId, taskId);
        skipImport(result.bodyHistoryTasks, "missing_versions");
        return;
    }
    const local = context.db.query(
        "SELECT 1 FROM body_versions WHERE task_id = ? AND (author_kind IS NULL OR author_kind != 'import') LIMIT 1",
    ).get(taskId);
    if (local) {
        skipImport(result.bodyHistoryTasks, "local_edits");
        for (const _row of versions.iterate(oldId)) skipImport(result.bodyVersions, "local_edits");
        return;
    }
    const imported = context.db.query(
        `SELECT 1 FROM body_versions WHERE task_id = ? AND json_valid(legacy)
         AND json_extract(legacy, '$.version') IS NOT NULL LIMIT 1`,
    ).get(taskId);
    if (imported) {
        const known = context.db.query(
            `SELECT 1 FROM body_versions WHERE task_id = ? AND json_valid(legacy)
             AND json_extract(legacy, '$.version') = ? LIMIT 1`,
        );
        let changed = false;
        for (const old of versions.iterate(oldId)) {
            if (known.get(taskId, old.version)) {
                skipImport(result.bodyVersions, "already_imported");
            } else {
                changed = true;
                skipImport(result.bodyVersions, "source_changed");
            }
        }
        skipImport(result.bodyHistoryTasks, changed ? "source_changed" : "already_imported");
        return;
    }
    if (context.db.query("SELECT 1 FROM legacy_import_empty_histories WHERE task_id = ?").get(taskId)) {
        for (const _row of versions.iterate(oldId)) skipImport(result.bodyVersions, "source_changed");
        skipImport(result.bodyHistoryTasks, "source_changed");
        return;
    }
    context.db.query("DELETE FROM body_versions WHERE task_id = ?").run(taskId);
    const insert = context.db.query(
        `INSERT INTO body_versions (task_id, version, body, created_at, author_kind, author_session_id, legacy)
         VALUES (?, ?, ?, ?, 'import', NULL, ?)`,
    );
    let version = 0;
    let lastBody = "";
    for (const old of versions.iterate(oldId)) {
        if (!Number.isSafeInteger(old.version) || old.version < 1) throw new ArcStoreError("invalid_request", `Invalid source body version: ${oldId}`);
        lastBody = text(old.body, "source version body");
        checkFieldCap("body", lastBody, `${oldId} body version ${old.version}`);
        const node = text(old.node_id, "source version author");
        const session = text(old.session, "source version session");
        const created = timestamp(old.created_at, "source version time");
        version++;
        insert.run(taskId, version, lastBody, created, JSON.stringify({
            issue_id: oldId, version: old.version, node_id: node, session, created_at: old.created_at,
        }));
        result.bodyVersions.imported++;
    }
    if (lastBody !== task.body) {
        checkFieldCap("body", task.body, `${oldId} current body`);
        version++;
        insert.run(taskId, version, task.body, task.updated_at, JSON.stringify({ issue_id: oldId, synthetic: "current_head" }));
    }
    context.db.query("UPDATE tasks SET body_version = ? WHERE id = ?").run(version, taskId);
    result.bodyHistoryTasks.imported++;
}

import type { SQLQueryBindings } from "bun:sqlite";
import { writeAuthor } from "./author.ts";
import { appendEvent } from "./events.ts";
import { ArcStoreError } from "./errors.ts";
import { checkFieldCap } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { text } from "./internal.ts";
import { requireKey } from "./ids.ts";
import { paging } from "./paging.ts";
import { PROJECT_JOIN, SUMMARY_COLUMNS, fromSummaryRow, getTask, type TaskSummaryRow } from "./tasks.ts";
import type { ArcTaskSummary, CursorPageOptions, Page, Task, TaskStatus, TaskTransition, TransitionOptions } from "./types.ts";

interface Rule {
    from: readonly TaskStatus[];
    to: TaskStatus;
}

interface ReadyCursor {
    scope: string;
    priority: number;
    createdAt: string;
    id: number;
}

const rules: Record<TaskTransition, Rule> = {
    publish: { from: ["draft", "needs_breakdown"], to: "ready" },
    breakdown: { from: ["draft", "ready", "in_progress"], to: "needs_breakdown" },
    start: { from: ["ready"], to: "in_progress" },
    review: { from: ["in_progress"], to: "review" },
    done: { from: ["in_progress", "review"], to: "done" },
    fail: { from: ["in_progress", "review", "blocked"], to: "failed" },
    release: { from: ["in_progress", "review", "blocked"], to: "ready" },
    block: { from: ["in_progress"], to: "blocked" },
    unblock: { from: ["blocked"], to: "ready" },
};

const transitionPhrases: Record<TaskTransition, string> = {
    publish: "published",
    breakdown: "marked as needing breakdown",
    start: "started",
    review: "sent for review",
    done: "marked done",
    fail: "marked failed",
    release: "released",
    block: "blocked",
    unblock: "unblocked",
};

const statusPhrases: Record<TaskStatus, string> = {
    draft: "a draft",
    needs_breakdown: "awaiting breakdown",
    ready: "ready",
    in_progress: "in progress",
    blocked: "blocked",
    review: "in review",
    done: "done",
    failed: "failed",
};

export function transitionTask(context: Context, ref: string, transition: TaskTransition, options: TransitionOptions = {}): Task {
    const author = writeAuthor(options.author);
    if (!Object.hasOwn(rules, transition)) throw new ArcStoreError("invalid_request", `Invalid task transition. Allowed: ${Object.keys(rules).join(", ")}.`);
    const rule = rules[transition];
    const reason = options.reason === undefined ? "" : text(options.reason, "transition reason");
    checkFieldCap("comment", reason);
    if (reason && transition !== "block" && transition !== "unblock" && transition !== "fail") {
        throw new ArcStoreError("invalid_request", "Transition does not accept a reason");
    }
    return context.db.transaction(() => {
        const key = requireKey(context, ref);
        const task = getTask(context, ref)!;
        if (task.kind !== "task" || !rule.from.includes(task.status)) {
            const allowed = task.kind === "task" ? Object.entries(rules).filter(([, value]) => value.from.includes(task.status)).map(([name]) => name) : [];
            const guidance = allowed.length ? `Allowed: ${allowed.join(", ")}.` : `No transitions are available from ${task.status}.`;
            throw new ArcStoreError("conflict", `This ${task.kind} is ${statusPhrases[task.status]}, so it cannot be ${transitionPhrases[transition]}. ${guidance}`);
        }
        if (transition === "start") {
            const dependencies = context.db.query<{ place: string; number: number; title: string; total: number }, [number]>(
                `SELECT dependency.place, dependency.number, substr(dependency.title, 1, 60) AS title, COUNT(*) OVER () AS total
                 FROM task_dependencies d JOIN tasks dependency ON dependency.id = d.dependency_id
                 WHERE d.task_id = ? AND dependency.status != 'done' ORDER BY dependency.number LIMIT 5`,
            ).all(key);
            if (dependencies.length) {
                const items = dependencies.map(item => `${item.place}-${item.number} (${item.title.slice(0, 48)}${item.title.length > 48 ? "..." : ""})`);
                const more = dependencies[0]!.total - items.length;
                throw new ArcStoreError("conflict", `Task has unfinished dependencies. Complete them and retry: ${items.join(", ")}${more ? `, ${more} more` : ""}.`);
            }
        }
        const now = new Date().toISOString();
        context.db.query("UPDATE tasks SET status = ?, status_changed_at = ?, updated_at = ? WHERE id = ?")
            .run(rule.to, now, now, key);
        if (transition === "block" || transition === "unblock" || (transition === "fail" && reason)) {
            const kind = transition === "fail" ? "comment" : transition;
            context.db.query(`INSERT INTO comments (task_id, kind, comment_kind, body, created_at, author_kind, author_session_id)
                VALUES (?, ?, '', ?, ?, ?, ?)`).run(key, kind, reason, now, author.kind, author.sessionId);
        }
        appendEvent(context, transition, key, author, reason);
        return getTask(context, ref)!;
    }).immediate();
}

export function listReady(context: Context, options: CursorPageOptions = {}): Page<ArcTaskSummary> {
    const limit = paging({ limit: options.limit }, {}).limit;
    const scope = `ready:${context.place}`;
    let cursor: ReadyCursor | null = null;
    if (options.cursor != null) {
        if (typeof options.cursor !== "string" || options.cursor.length > 2048) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        try {
            cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as ReadyCursor;
            if (!cursor || cursor.scope !== scope || !Number.isInteger(cursor.priority) || cursor.priority < 1 || cursor.priority > 6
                || typeof cursor.createdAt !== "string" || !Number.isSafeInteger(cursor.id) || cursor.id < 1) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        } catch {
            throw new ArcStoreError("invalid_request", "Invalid page cursor");
        }
    }
    const rank = "CASE WHEN priority = 0 THEN 6 ELSE priority END";
    const args: SQLQueryBindings[] = [context.place];
    let where = ` WHERE place = ? AND kind = 'task' AND status = 'ready' AND archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM task_dependencies d JOIN tasks dependency ON dependency.id = d.dependency_id
            WHERE d.task_id = tasks.id AND dependency.status != 'done')`;
    if (cursor) {
        where += ` AND (${rank}, created_at, id) > (?, ?, ?)`;
        args.push(cursor.priority, cursor.createdAt, cursor.id);
    }
    args.push(limit + 1);
    const rows = context.db.query<TaskSummaryRow, SQLQueryBindings[]>(
        `SELECT ${SUMMARY_COLUMNS} FROM tasks${PROJECT_JOIN}${where} ORDER BY ${rank}, created_at, id LIMIT ?`,
    ).all(...args);
    const more = rows.length > limit;
    const last = rows[Math.min(rows.length, limit) - 1];
    return {
        items: rows.slice(0, limit).map(row => fromSummaryRow(context, row)),
        nextCursor: more && last ? Buffer.from(JSON.stringify({ scope, priority: last.priority || 6,
            createdAt: last.created_at, id: last.id })).toString("base64url") : null,
    };
}

import { createHash } from "node:crypto";
import type { SQLQueryBindings } from "bun:sqlite";
import { readAuthor } from "./author.ts";
import { ArcStoreError } from "./errors.ts";
import { checkFilterTextCaps } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { fullId, requireKey } from "./ids.ts";
import { sequenceCursor, sequencePage } from "./sequence.ts";
import type { ArcEvent, Author, AuthorKind, EventKind, EventListOptions, EventPayload, Page } from "./types.ts";

interface EventTaskRow {
    number: number;
    title: string;
    topic: string;
}

interface EventRow {
    seq: number;
    kind: EventKind;
    task_ref: string;
    topic: string;
    payload: string;
    created_at: string;
    author_kind: AuthorKind;
    author_session_id: string | null;
}

export const eventKinds: readonly EventKind[] = ["create", "edit", "status", "dep_add", "dep_drop", "comment", "close", "archive",
    "publish", "breakdown", "start", "review", "done", "fail", "release", "block", "unblock"];

function excerptOf(message: string): string {
    let result = "";
    let count = 0;
    for (const character of message) {
        if (count === 200) break;
        result += character;
        count++;
    }
    return result;
}

export function appendEvent(context: Context, kind: EventKind, key: number, author: Author, excerpt?: string): void {
    const row = context.db.query<EventTaskRow, [number]>("SELECT number, title, topic FROM tasks WHERE id = ?").get(key);
    if (!row) throw new ArcStoreError("not_found", "Task not found for event");
    const taskId = fullId(context, row.number);
    const payload: EventPayload = { taskId, title: row.title };
    if (excerpt !== undefined && excerpt !== "") payload.excerpt = excerptOf(excerpt);
    context.db.query("INSERT INTO events (kind, task_ref, topic, payload, created_at, author_kind, author_session_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(kind, taskId, row.topic, JSON.stringify(payload), new Date().toISOString(), author.kind, author.sessionId);
}

export function getEventTail(context: Context): { sequence: number } {
    const row = context.db.query<{ seq: number }, []>("SELECT seq FROM events ORDER BY seq DESC LIMIT 1").get();
    return { sequence: row?.seq ?? 0 };
}

export function listEvents(context: Context, options: EventListOptions = {}): Page<ArcEvent> {
    if (options.afterSequence !== undefined && (!Number.isSafeInteger(options.afterSequence) || options.afterSequence < 0)) {
        throw new ArcStoreError("invalid_request", "Invalid event sequence");
    }
    if (options.cursor != null && options.afterSequence !== undefined) throw new ArcStoreError("invalid_request", "Choose a cursor or event sequence");
    if (options.topic !== undefined && typeof options.topic !== "string") throw new ArcStoreError("invalid_request", "Invalid event topic");
    checkFilterTextCaps(options);
    if (options.kinds !== undefined && (!Array.isArray(options.kinds) || options.kinds.length > eventKinds.length
        || options.kinds.some(kind => !eventKinds.includes(kind)))) throw new ArcStoreError("invalid_request", "Invalid event kind");
    const kinds = [...new Set(options.kinds ?? [])].sort();
    let taskId: string | null = null;
    if (options.task !== undefined) {
        const key = requireKey(context, options.task);
        const row = context.db.query<{ number: number }, [number]>("SELECT number FROM tasks WHERE id = ?").get(key)!;
        taskId = fullId(context, row.number);
    }
    const filter = JSON.stringify({ task: taskId, topic: options.topic ?? null, kinds });
    const scope = `events:${createHash("sha256").update(filter).digest("hex")}`;
    const page = sequencePage(options, scope);
    const args: SQLQueryBindings[] = [options.afterSequence ?? page.after];
    let where = " WHERE seq > ?";
    if (taskId !== null) { where += " AND task_ref = ?"; args.push(taskId); }
    if (options.topic !== undefined) { where += " AND topic = ?"; args.push(options.topic); }
    if (kinds.length > 0) {
        where += ` AND kind IN (${kinds.map(() => "?").join(", ")})`;
        args.push(...kinds);
    }
    args.push(page.limit + 1);
    const rows = context.db.query<EventRow, SQLQueryBindings[]>(
        `SELECT seq, kind, task_ref, topic, payload, created_at, author_kind, author_session_id FROM events${where} ORDER BY seq ASC LIMIT ?`,
    ).all(...args);
    const more = rows.length > page.limit;
    const last = rows[Math.min(rows.length, page.limit) - 1];
    return {
        items: rows.slice(0, page.limit).map(row => ({
            seq: row.seq, kind: row.kind, taskId: row.task_ref, topic: row.topic,
            payload: JSON.parse(row.payload) as EventPayload, createdAt: row.created_at,
            author: readAuthor(row.author_kind, row.author_session_id)!,

        })),
        nextCursor: more && last ? sequenceCursor(page, last.seq) : null,
    };
}

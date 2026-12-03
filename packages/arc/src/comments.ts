import type { SQLQueryBindings } from "bun:sqlite";
import { readAuthor, writeAuthor } from "./author.ts";
import { appendEvent } from "./events.ts";
import { ArcStoreError } from "./errors.ts";
import { checkFieldCap } from "./field-caps.ts";
import type { Context } from "./internal.ts";
import { text } from "./internal.ts";
import { fullId, requireKey } from "./ids.ts";
import { cursorClause, nextCursor, paging } from "./paging.ts";
import type { AuthorKind, Comment, CommentEntryKind, CommentInput, CommentKind, CommentListOptions, Page, WriteOptions } from "./types.ts";

interface CommentRow {
    id: number;
    kind: CommentEntryKind;
    comment_kind: CommentKind;
    body: string;
    created_at: string;
    author_kind: AuthorKind;
    author_session_id: string | null;
}

const entryKinds: readonly CommentEntryKind[] = ["block", "comment", "unblock", "close", "edit"];
const newEntryKinds: readonly string[] = ["comment", "close"];
const commentKinds: readonly CommentKind[] = ["", "decided", "accepted", "sent_back", "finding", "status"];

function taskRef(context: Context, key: number): string {
    const row = context.db.query<{ number: number }, [number]>("SELECT number FROM tasks WHERE id = ?").get(key)!;
    return fullId(context, row.number);
}

function fromRow(row: CommentRow, id: string): Comment {
    return { id: row.id, taskId: id, kind: row.kind, commentKind: row.comment_kind, body: row.body,
        createdAt: row.created_at, author: readAuthor(row.author_kind, row.author_session_id)! };
}

export function addComment(context: Context, ref: string, input: CommentInput, options: WriteOptions = {}): Comment {
    const author = writeAuthor(options.author);
    if (!input || typeof input !== "object") throw new ArcStoreError("invalid_request", "Invalid comment");
    const kind = input.kind ?? "comment";
    const commentKind = input.commentKind ?? "";
    if (!newEntryKinds.includes(kind)) throw new ArcStoreError("invalid_request", "Invalid comment entry kind");
    if (!commentKinds.includes(commentKind) || (kind !== "comment" && commentKind !== "")) throw new ArcStoreError("invalid_request", "Invalid comment kind. Allowed: empty, decided, accepted, sent_back, finding, status. Non-comment entries require empty.");
    const body = text(input.body, "comment");
    checkFieldCap("comment", body);
    return context.db.transaction(() => {
        const key = requireKey(context, ref);
        const createdAt = new Date().toISOString();
        const row = context.db.query<CommentRow, [number, string, string, string, string, string, string | null]>(
            `INSERT INTO comments (task_id, kind, comment_kind, body, created_at, author_kind, author_session_id)
             VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, kind, comment_kind, body, created_at, author_kind, author_session_id`,
        ).get(key, kind, commentKind, body, createdAt, author.kind, author.sessionId)!;
        appendEvent(context, kind === "close" ? "close" : "comment", key, author, body);
        return fromRow(row, taskRef(context, key));
    }).immediate();
}

export function listComments(context: Context, ref: string, options: CommentListOptions = {}): Page<Comment> {
    const key = requireKey(context, ref);
    if (options.kind !== undefined && !entryKinds.includes(options.kind)) throw new ArcStoreError("invalid_request", "Invalid comment entry kind");
    if (options.commentKind !== undefined && !commentKinds.includes(options.commentKind)) throw new ArcStoreError("invalid_request", "Invalid comment kind. Allowed: empty, decided, accepted, sent_back, finding, status.");
    const filter = { collection: "comments", task: key, kind: options.kind ?? null, commentKind: options.commentKind ?? null };
    const page = paging({ limit: options.limit, cursor: options.cursor, order: "oldest" }, filter);
    const args: SQLQueryBindings[] = [key];
    let where = " WHERE task_id = ?";
    if (options.kind !== undefined) { where += " AND kind = ?"; args.push(options.kind); }
    if (options.commentKind !== undefined) { where += " AND comment_kind = ?"; args.push(options.commentKind); }
    where += cursorClause(page, "id", args);
    args.push(page.limit + 1);
    const rows = context.db.query<CommentRow, SQLQueryBindings[]>(
        `SELECT id, kind, comment_kind, body, created_at, author_kind, author_session_id FROM comments${where} ORDER BY created_at ASC, id ASC LIMIT ?`,
    ).all(...args);
    const more = rows.length > page.limit;
    const last = rows[Math.min(rows.length, page.limit) - 1];
    const id = taskRef(context, key);
    return {
        items: rows.slice(0, page.limit).map(row => fromRow(row, id)),
        nextCursor: more && last ? nextCursor(page, last.created_at, last.id) : null,
    };
}

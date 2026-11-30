import type { ArcStore } from "../../packages/arc/src/index.ts";
import { commentMetadata } from "./arc-tool-results.ts";

interface Cursor {
    task: string;
    store: string | null;
    index: number;
}

function encode(cursor: Cursor): string {
    return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decode(value: unknown, task: string): Cursor {
    if (value === undefined) return { task, store: null, index: 0 };
    if (typeof value !== "string" || value.length > 4096) throw new Error("Invalid comments cursor");
    try {
        const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Cursor;
        if (!cursor || cursor.task !== task || (cursor.store !== null && typeof cursor.store !== "string")
            || !Number.isInteger(cursor.index) || cursor.index < 0 || cursor.index >= 20) throw new Error();
        return cursor;
    } catch {
        throw new Error("Invalid comments cursor for this task");
    }
}

export function commentPage(store: ArcStore, task: string, input: Readonly<Record<string, unknown>>) {
    const cursor = decode(input.cursor, task);
    const offset = input.body_offset === undefined ? 0 : input.body_offset;
    if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw new Error("Invalid body_offset");
    const page = store.listComments(task, { limit: 20, cursor: cursor.store });
    if (cursor.index >= page.items.length && (cursor.index > 0 || offset !== 0)) throw new Error("Invalid comments cursor or body_offset");
    const entries: Array<Record<string, unknown>> = [];
    let budget = 8192;
    for (let index = cursor.index; index < page.items.length; index++) {
        const entry = page.items[index]!;
        const chars = Array.from(entry.body);
        const start = index === cursor.index ? offset as number : 0;
        if (start > chars.length || (start === chars.length && start > 0)) throw new Error("Invalid body_offset");
        if (budget === 0) {
            return { entries, next_cursor: encode({ ...cursor, index }), next_body_offset: null };
        }
        const chunk = chars.slice(start, start + budget).join("");
        const used = Math.min(chars.length - start, budget);
        budget -= used;
        const complete = start + used === chars.length;
        entries.push({ ...commentMetadata(entry), body_chunk: chunk, body_complete: complete });
        if (!complete) {
            return { entries, next_cursor: encode({ ...cursor, index }), next_body_offset: start + used };
        }
    }
    return {
        entries,
        next_cursor: page.nextCursor === null ? null : encode({ task, store: page.nextCursor, index: 0 }),
        next_body_offset: null,
    };
}

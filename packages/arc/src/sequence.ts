import { ArcStoreError } from "./errors.ts";
import { paging } from "./paging.ts";
import type { CursorPageOptions } from "./types.ts";

interface SequenceCursor {
    scope: string;
    after: number;
}

export interface SequencePage {
    limit: number;
    after: number;
    scope: string;
}

export function sequencePage(options: CursorPageOptions, scope: string): SequencePage {
    const limit = paging({ limit: options.limit }, {}).limit;
    let after = 0;
    if (options.cursor != null) {
        if (typeof options.cursor !== "string" || options.cursor.length > 2048) throw new ArcStoreError("invalid_request", "Invalid page cursor");
        try {
            const cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as SequenceCursor;
            if (!cursor || cursor.scope !== scope || !Number.isSafeInteger(cursor.after) || cursor.after < 1) throw new ArcStoreError("invalid_request", "");
            after = cursor.after;
        } catch {
            throw new ArcStoreError("invalid_request", "Invalid page cursor");
        }
    }
    return { limit, after, scope };
}

export function sequenceCursor(page: SequencePage, after: number): string {
    return Buffer.from(JSON.stringify({ scope: page.scope, after })).toString("base64url");
}

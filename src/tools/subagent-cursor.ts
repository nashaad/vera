import type { ReverseSessionCursor } from "../store/session-reverse-page.ts";

const HISTORY_PREFIX = "h1.";
const REQUEST_PREFIX = "r1.";
const REQUESTS_PREFIX = "q1.";
const MAX_CURSOR_LENGTH = 2_048;

export type SubagentReadCursor =
    | { readonly kind: "history"; readonly cursor: ReverseSessionCursor }
    | { readonly kind: "request"; readonly offset: number }
    | { readonly kind: "requests"; readonly offset: number };

export function encodeSubagentHistoryCursor(cursor: ReverseSessionCursor): string {
    const body = JSON.stringify([
        cursor.position,
        cursor.before,
        cursor.device,
        cursor.inode,
        cursor.observedSize,
        cursor.anchor.offset,
        cursor.anchor.length,
        cursor.anchor.id,
        cursor.skip ?? null,
    ]);
    return `${HISTORY_PREFIX}${Buffer.from(body, "utf8").toString("base64url")}`;
}

export function encodeSubagentRequestCursor(offset: number | null): string | null {
    return offset === null ? null : `${REQUEST_PREFIX}${offset}`;
}

export function encodeSubagentRequestsCursor(offset: number | null): string | null {
    return offset === null ? null : `${REQUESTS_PREFIX}${offset}`;
}

export function decodeSubagentCursor(value: string): SubagentReadCursor | undefined {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_CURSOR_LENGTH) return undefined;
    if (value.startsWith(REQUEST_PREFIX)) {
        const offset = decodeOffset(value.slice(REQUEST_PREFIX.length));
        return offset === undefined ? undefined : { kind: "request", offset };
    }
    if (value.startsWith(REQUESTS_PREFIX)) {
        const offset = decodeOffset(value.slice(REQUESTS_PREFIX.length));
        return offset === undefined ? undefined : { kind: "requests", offset };
    }
    if (!value.startsWith(HISTORY_PREFIX)) return undefined;
    const body = value.slice(HISTORY_PREFIX.length);
    if (body.length === 0 || !/^[A-Za-z0-9_-]+$/.test(body)) return undefined;
    let parsed: unknown;
    try {
        parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
        return undefined;
    }
    if (!Array.isArray(parsed) || parsed.length !== 9) return undefined;
    const [position, before, device, inode, observedSize, anchorOffset, anchorLength, anchorId, skip] = parsed;
    if (!isOffset(position) || !isOffset(before) || !isOffset(device) || !isOffset(inode)
        || !isOffset(observedSize) || !isOffset(anchorOffset) || !isOffset(anchorLength)) {
        return undefined;
    }
    if (typeof anchorId !== "string" || anchorId.length === 0) return undefined;
    if (skip !== null && skip !== "tail" && skip !== "oversized") return undefined;
    return {
        kind: "history",
        cursor: {
            position,
            before,
            device,
            inode,
            observedSize,
            anchor: { offset: anchorOffset, length: anchorLength, id: anchorId },
            ...(skip === null ? {} : { skip }),
        },
    };
}

export function decodeSubagentHistoryCursor(value: string): ReverseSessionCursor | undefined {
    const decoded = decodeSubagentCursor(value);
    return decoded?.kind === "history" ? decoded.cursor : undefined;
}

function decodeOffset(value: string): number | undefined {
    if (!/^(0|[1-9][0-9]*)$/.test(value)) return undefined;
    const offset = Number(value);
    return Number.isSafeInteger(offset) ? offset : undefined;
}

function isOffset(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

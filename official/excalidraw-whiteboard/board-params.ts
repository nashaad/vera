import { BOARD_LIST_MAX } from "./store";

export class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

export function requireFlag(body: Record<string, unknown>, key: string): boolean {
    const value = body[key];
    if (typeof value !== "boolean") {
        throw new HttpError(400, `${key} must be true or false`);
    }
    return value;
}

export function wantsStarredOnly(url: URL): boolean {
    return url.searchParams.get("starred") === "1";
}

export function readPreviewRev(url: URL): number | null {
    const raw = url.searchParams.get("rev");
    return raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
}

// The list is capped at BOARD_LIST_MAX whatever the request asks for.
export function readListLimit(url: URL): number {
    const raw = url.searchParams.get("limit");
    if (raw === null) {
        return BOARD_LIST_MAX;
    }
    if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new HttpError(400, "limit must be a whole number of 1 or more");
    }
    return Math.min(Number(raw), BOARD_LIST_MAX);
}

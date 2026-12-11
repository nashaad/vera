export const MAX_SESSION_TITLE_BYTES = 200;

// Line breaks collapse so a model-written title still reads as one line.
export function normalizeSessionTitle(title: unknown): string | undefined {
    if (typeof title !== "string") {
        return undefined;
    }
    const collapsed = title.replaceAll(/\s+/g, " ").trim();
    return collapsed.length === 0
            || collapsed.includes("\0")
            || Buffer.byteLength(collapsed, "utf8") > MAX_SESSION_TITLE_BYTES
        ? undefined
        : collapsed;
}

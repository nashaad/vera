/** A provider refresh that produced no list. `reason` is one plain sentence that is safe to show. */
export interface CatalogRefreshRefusal {
    readonly reason: string;
}

export function catalogRefreshRefusal(reason: string): CatalogRefreshRefusal {
    return { reason };
}

export function isCatalogRefreshRefusal(value: unknown): value is CatalogRefreshRefusal {
    return typeof value === "object" && value !== null && typeof (value as { reason?: unknown }).reason === "string";
}

const MAX_REFUSAL_REASON_LENGTH = 300;
const REDACTED = "[redacted]";

/**
 * Replaces each secret, raw and percent-encoded, then flattens line breaks,
 * drops other control characters and caps the length.
 */
export function boundedRefusalReason(message: string, secrets: readonly string[]): string {
    let text = message;
    for (const secret of secrets) {
        if (secret === "") continue;
        for (const form of new Set([secret, encodeURIComponent(secret)])) {
            text = text.split(form).join(REDACTED);
        }
    }
    text = text
        .replace(/[\r\n\t]/g, " ")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim();
    return text.length > MAX_REFUSAL_REASON_LENGTH
        ? `${text.slice(0, MAX_REFUSAL_REASON_LENGTH - 1)}…`
        : text;
}

export type NoticeFactValue = string | number | boolean;
export type FlatFacts = Readonly<Record<string, NoticeFactValue>>;
export type NoticeFacts = FlatFacts;
export type DeliveryFacts = FlatFacts;

export const NOTICE_FACTS_MAX_ENTRIES = 16;
export const NOTICE_FACT_TEXT_MAX = 200;
export const DELIVERY_FACT_TEXT_MAX = 256;
export const NOTICE_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export function isNoticeFacts(value: unknown): value is NoticeFacts {
    return isFlatFacts(value, NOTICE_FACT_TEXT_MAX, false);
}

export function isDeliveryFacts(value: unknown): value is DeliveryFacts {
    return isFlatFacts(value, DELIVERY_FACT_TEXT_MAX, true);
}

function isFlatFacts(value: unknown, textMax: number, allowControls: boolean): value is FlatFacts {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Object.keys(value);
    if (keys.length > NOTICE_FACTS_MAX_ENTRIES) return false;
    for (const key of keys) {
        if (!NOTICE_KEY_PATTERN.test(key)) return false;
        const entry: unknown = (value as Record<string, unknown>)[key];
        if (typeof entry === "number") {
            if (!Number.isFinite(entry)) return false;
        } else if (typeof entry === "string") {
            if (entry.length > textMax || (!allowControls && CONTROL_CHARACTERS.test(entry))) return false;
        } else if (typeof entry !== "boolean") {
            return false;
        }
    }
    return true;
}

import { ArcStoreError } from "./errors.ts";

type Field = "title" | "body" | "project name" | "project brief" | "comment" | "topic" | "assignee" | "created session";

const TITLE_CHARACTER_CAP = 500;
const TOPIC_CHARACTER_CAP = 200;
const SHORT_FIELD_CHARACTER_CAP = 200;

interface FilterTextValues {
    q?: unknown;
    topic?: unknown;
}

export function checkFieldCap(field: Field, value: string | null, oldId?: string): void {
    if (value === null) return;
    const bytes = field === "body" || field === "project brief" || field === "comment";
    const cap = field === "title" || field === "project name" ? TITLE_CHARACTER_CAP : field === "body" ? 256 * 1024 : field === "project brief" || field === "comment" ? 64 * 1024 : field === "topic" ? TOPIC_CHARACTER_CAP : SHORT_FIELD_CHARACTER_CAP;
    let size = 0;
    if (bytes) size = Buffer.byteLength(value, "utf8");
    else for (const _ of value) size++;
    if (size > cap) {
        throw new ArcStoreError("too_large", `${oldId === undefined ? "" : `Legacy record ${oldId}: `}${field} exceeds ${cap} ${bytes ? "UTF-8 bytes" : "characters"} (actual: ${size})`);
    }
}

export function checkSavedFilterNameSize(name: string): void {
    if (Buffer.byteLength(name) > 256) throw new ArcStoreError("too_large", "Filter name is too long (maximum 256 bytes)");
}

export function checkFilterTextCaps(options: FilterTextValues): void {
    for (const [field, cap] of [["q", TITLE_CHARACTER_CAP], ["topic", TOPIC_CHARACTER_CAP]] as const) {
        const value = options[field];
        if (typeof value !== "string") continue;
        let size = 0;
        for (const _ of value) {
            if (++size > cap) throw new ArcStoreError("invalid_request", `${field} exceeds ${cap} characters`);
        }
    }
}

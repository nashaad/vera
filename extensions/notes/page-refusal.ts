import { NotesRefusal } from "./store/refusal.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";

export function pageRefusal(error: NotesRefusal): JsonValue {
    return { notes_refusal: { status: error.status, message: error.message } };
}

export function decodePageRefusal(value: unknown): NotesRefusal | undefined {
    if (value === null || typeof value !== "object" || !("notes_refusal" in value)) return undefined;
    const refusal = value.notes_refusal;
    if (refusal === null || typeof refusal !== "object" || !("status" in refusal) || !("message" in refusal)) return undefined;
    const { status, message } = refusal;
    if ((status !== 400 && status !== 404 && status !== 409 && status !== 413 && status !== 415) || typeof message !== "string") return undefined;
    return new NotesRefusal(message, status);
}

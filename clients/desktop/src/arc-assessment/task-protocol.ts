import { NOTE_LIMIT } from "../../../../src/page-server/note-limit.ts";
import type { ArcAssessResult } from "../../../ui/src/protocol/bridge.ts";

// The main process imports only this file from this folder; the rest reads notes and calls the host in the task process.

export const ARC_ASSESS_TASK_SERVICE = "Vera Arc Assessment";
export const ARC_ASSESS_TASK_FILE = "arc-assessment.cjs";

const MAX_SOCKET_PATH_CHARS = 4_096;
const MAX_NOTE_ID_CHARS = 128;
const MAX_MESSAGE_CHARS = 4_096;

export interface ArcAssessTask {
    readonly kind: "assess";
    readonly socketPath: string;
    readonly noteIds: readonly string[];
}

export function parseArcAssessTask(value: unknown): ArcAssessTask | undefined {
    if (!isFields(value) || value.kind !== "assess") return undefined;
    if (typeof value.socketPath !== "string" || value.socketPath.length === 0 || value.socketPath.length > MAX_SOCKET_PATH_CHARS) return undefined;
    const noteIds = noteIdsArgument(value.noteIds);
    return noteIds === undefined ? undefined : { kind: "assess", socketPath: value.socketPath, noteIds };
}

export function parseArcAssessTaskReply(value: unknown): ArcAssessResult | undefined {
    if (!isFields(value)) return undefined;
    if (value.ok === true) return { ok: true };
    if (value.ok === false && typeof value.message === "string" && value.message.length <= MAX_MESSAGE_CHARS) {
        return { ok: false, message: value.message };
    }
    return undefined;
}

// The ids a window may ask to assess: at most NOTE_LIMIT, each a non-empty short string, no repeats.
export function noteIdsArgument(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || value.length > NOTE_LIMIT) return undefined;
    if (!value.every(isNoteId)) return undefined;
    return [...new Set(value)];
}

function isNoteId(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= MAX_NOTE_ID_CHARS;
}

function isFields(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

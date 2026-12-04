export const ANNEX_FILE_SAVE_TASK_SERVICE = "Vera Annex File Save";
export const ANNEX_FILE_SAVE_TASK_FILE = "annex-file-save.cjs";
export const ANNEX_FILE_SAVE_MAX_BYTES = 128 * 1024 * 1024;

export interface AnnexFileSaveTask {
    url: string;
    temporaryPath: string;
}

export type AnnexFileSaveTaskReply = { ok: true; bytes: number } | { ok: false; reason: string };

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAnnexFileSaveTask(value: unknown): AnnexFileSaveTask | undefined {
    if (!record(value) || Object.keys(value).length !== 2 || typeof value.url !== "string" || value.url.length === 0 || value.url.length > 16384 || typeof value.temporaryPath !== "string" || value.temporaryPath.length === 0 || value.temporaryPath.length > 4096 || value.temporaryPath.includes("\0")) return undefined;
    return { url: value.url, temporaryPath: value.temporaryPath };
}

export function parseAnnexFileSaveTaskReply(value: unknown): AnnexFileSaveTaskReply | undefined {
    if (!record(value) || Object.keys(value).length !== 2) return undefined;
    if (value.ok === true && typeof value.bytes === "number" && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && value.bytes <= ANNEX_FILE_SAVE_MAX_BYTES) return { ok: true, bytes: value.bytes };
    if (value.ok === false && typeof value.reason === "string" && value.reason.length > 0 && value.reason.length <= 200 && !/[\x00-\x1f\x7f]/.test(value.reason)) return { ok: false, reason: value.reason };
    return undefined;
}

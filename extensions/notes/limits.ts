import { NotesRefusal } from "./store/refusal.ts";

export const MAX_NOTE_BYTES = 1024 * 1024;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOAD_IMAGES = 200;
export const MAX_UPLOAD_IMAGE_BYTES = 128 * 1024 * 1024;
export const MAX_NOTE_IMAGE_ITEMS = 500;
export const MAX_NOTE_LINKED_PATHS = 1000;
export const MAX_IMAGE_PATH_BYTES = 1024;
export const MAX_NOTE_IMAGE_BYTES = 120 * 1024 * 1024;
export const IMAGE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_NOTE_ZIP_BYTES = MAX_NOTE_BYTES + MAX_NOTE_IMAGE_BYTES
    + (MAX_NOTE_LINKED_PATHS + 1) * (92 + 2 * MAX_IMAGE_PATH_BYTES) + 22;

export function noteBytes(text: string): number {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_NOTE_BYTES) {
        throw new NotesRefusal(`note text exceeds the 1 MiB limit (${MAX_NOTE_BYTES} bytes)`, 413);
    }
    return bytes;
}

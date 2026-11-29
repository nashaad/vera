export const MAX_NOTE_BYTES = 1024 * 1024;

export function noteBytes(text: string): number {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_NOTE_BYTES) {
        throw new Error(`note text exceeds the 1 MiB limit (${MAX_NOTE_BYTES} bytes)`);
    }
    return bytes;
}

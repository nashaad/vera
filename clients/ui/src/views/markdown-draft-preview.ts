import { MAX_FILE_PREVIEW_BYTES, type FilePreview } from "../protocol/bridge.ts";

export function markdownDraftPreview(text: string, size: number): FilePreview {
    if (size <= MAX_FILE_PREVIEW_BYTES) return { ok: true, text, size, cut: false };

    let end = 0;
    let bytes = 0;
    while (end < text.length) {
        const code = text.codePointAt(end)!;
        const width = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
        if (bytes + width > MAX_FILE_PREVIEW_BYTES) break;
        bytes += width;
        end += code > 0xffff ? 2 : 1;
    }
    const newline = end === 0 ? -1 : text.lastIndexOf("\n", end - 1);
    if (newline >= 0) end = newline + 1;
    return { ok: true, text: text.slice(0, end), size, cut: true };
}

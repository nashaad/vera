export function safeItemId(id: string): boolean {
    return /^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id);
}

export type SniffedImage = { readonly mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; readonly ext: string };

// Detects the format from the leading bytes. SVG and anything else return undefined.
export function sniffImage(bytes: Uint8Array): SniffedImage | undefined {
    const at = (offset: number, text: string): boolean => {
        for (let i = 0; i < text.length; i++) if (bytes[offset + i] !== text.charCodeAt(i)) return false;
        return true;
    };
    if (bytes.length >= 8 && bytes[0] === 0x89 && at(1, "PNG\r\n\x1a\n")) return { mime: "image/png", ext: ".png" };
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: "image/jpeg", ext: ".jpg" };
    if (bytes.length >= 6 && (at(0, "GIF87a") || at(0, "GIF89a"))) return { mime: "image/gif", ext: ".gif" };
    if (bytes.length >= 12 && at(0, "RIFF") && at(8, "WEBP")) return { mime: "image/webp", ext: ".webp" };
    return undefined;
}

export function looksLikeSvg(bytes: Uint8Array): boolean {
    const head = Buffer.from(bytes.subarray(0, 4096)).toString("utf8").replace(/^﻿/, "").trimStart().toLowerCase();
    return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

import { SESSION_GLYPH_COUNT, SESSION_TAG_COLORS, type GlyphIcon } from "../protocol/session-tags.ts";

export { SESSION_GLYPH_NAMES } from "../protocol/session-tags.ts";

export function generatedSessionGlyph(id: string): GlyphIcon {
    let hash = 2166136261;
    for (let index = 0; index < id.length; index++) {
        hash = Math.imul(hash ^ id.charCodeAt(index), 16777619);
    }
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x7feb352d);
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x846ca68b);
    hash = (hash ^ (hash >>> 16)) >>> 0;
    return { kind: "glyph", glyph: hash % SESSION_GLYPH_COUNT, color: SESSION_TAG_COLORS[Math.floor(hash / SESSION_GLYPH_COUNT) % SESSION_TAG_COLORS.length]! };
}

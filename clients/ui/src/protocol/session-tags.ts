export const SESSION_TAG_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "pink", "gray"] as const;
export type SessionTagColor = typeof SESSION_TAG_COLORS[number];
export const SESSION_GLYPH_NAMES: readonly string[] = [
    "Crossing", "Sunrise", "Trellis", "Compass", "Lantern", "Pinwheel", "Beacon", "Mosaic",
    "Crown", "Sail", "Petal", "Kite", "Arcade", "Lattice", "Signal", "Diamond",
    "Cascade", "Cross", "Clover", "Spokes", "Bridge", "Pyramid", "Waves", "Portal",
    "Star", "Steps", "Window", "Ribbon", "Anchor", "Fan", "Blossom", "Mountain",
    "Tiles", "Hourglass", "Helix", "Chevron", "Cradle", "Sprout", "Prism", "Stripes",
    "Satellite", "Weave", "Flare", "Columns",
];
export const SESSION_GLYPH_COUNT = SESSION_GLYPH_NAMES.length;
export const MAX_SESSION_TAGS = 500;
export const MAX_RECENT_SESSION_ICONS = 24;

export interface GlyphIcon { readonly kind: "glyph"; readonly glyph: number; readonly color: SessionTagColor }
export interface EmojiIcon { readonly kind: "emoji"; readonly emoji: string }
export type SessionIcon = GlyphIcon | EmojiIcon;
export interface SessionTag { readonly color?: SessionTagColor; readonly icon?: SessionIcon }
export interface SavedSessionTags {
    readonly sessions: Readonly<Record<string, SessionTag>>;
    readonly recent: readonly SessionIcon[];
    readonly order: readonly string[];
}

export const NO_SESSION_TAGS: SavedSessionTags = { sessions: {}, recent: [], order: [] };
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const emojiPattern = /^(?:\p{Regional_Indicator}{2}|[\p{Emoji}\p{Extended_Pictographic}\u200d\ufe0f\u20e3\u{e0020}-\u{e007f}])+$/u;
const emojiBase = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u;

export function isSessionTagId(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= 256;
}
export function isSessionTagColor(value: unknown): value is SessionTagColor {
    return typeof value === "string" && (SESSION_TAG_COLORS as readonly string[]).includes(value);
}
function object(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function isSingleEmoji(value: unknown): value is string {
    return typeof value === "string" && value.length <= 64 && emojiPattern.test(value) && emojiBase.test(value) && [...segmenter.segment(value)].length === 1;
}
export function parseSessionIcon(value: unknown): SessionIcon | undefined {
    if (!object(value)) return undefined;
    if (value.kind === "glyph" && Number.isInteger(value.glyph) && (value.glyph as number) >= 0 && (value.glyph as number) < SESSION_GLYPH_COUNT && isSessionTagColor(value.color)) {
        return { kind: "glyph", glyph: value.glyph as number, color: value.color };
    }
    if (value.kind === "emoji" && isSingleEmoji(value.emoji)) {
        return { kind: "emoji", emoji: value.emoji };
    }
    return undefined;
}
export function parseSessionTags(value: unknown): SavedSessionTags | undefined {
    if (!object(value) || !object(value.sessions) || !Array.isArray(value.recent)) return undefined;
    const entries = Object.entries(value.sessions);
    if (!entries.every(([id, tag]) => isSessionTagId(id) && object(tag))) return undefined;
    if (!value.recent.every(object)) return undefined;
    const order = value.order === undefined ? entries.map(([id]) => id) : value.order;
    if (!Array.isArray(order) || !order.every(isSessionTagId) || new Set(order).size !== order.length || order.length !== entries.length || !order.every((id) => Object.hasOwn(value.sessions as object, id))) return undefined;
    const sessions: Record<string, SessionTag> = Object.create(null);
    const kept: string[] = [];
    for (const id of order) {
        const tag = value.sessions[id] as Record<string, unknown>;
        const color = isSessionTagColor(tag.color) ? tag.color : undefined;
        const icon = parseSessionIcon(tag.icon);
        if (color !== undefined || icon !== undefined) {
            sessions[id] = { ...(color === undefined ? {} : { color }), ...(icon === undefined ? {} : { icon }) };
            kept.push(id);
        }
    }
    for (const id of kept.splice(0, Math.max(0, kept.length - MAX_SESSION_TAGS))) delete sessions[id];
    const recent = value.recent.map(parseSessionIcon).filter((icon): icon is SessionIcon => icon !== undefined).slice(0, MAX_RECENT_SESSION_ICONS);
    return { sessions, recent, order: kept };
}
function update(tags: SavedSessionTags, id: string, tag: SessionTag, recent = tags.recent): SavedSessionTags {
    if (!isSessionTagId(id)) return tags;
    const sessions = { ...tags.sessions };
    const order = tags.order.filter((entry) => entry !== id);
    if (tag.color !== undefined || tag.icon !== undefined) {
        Object.defineProperty(sessions, id, { value: tag, enumerable: true, configurable: true, writable: true });
        order.push(id);
    } else delete sessions[id];
    while (order.length > MAX_SESSION_TAGS) delete sessions[order.shift()!];
    return { sessions, recent, order };
}
export function setTagColor(tags: SavedSessionTags, id: string, color: SessionTagColor | undefined): SavedSessionTags {
    if (color !== undefined && !isSessionTagColor(color)) return tags;
    const icon = Object.hasOwn(tags.sessions, id) ? tags.sessions[id]?.icon : undefined;
    return update(tags, id, { ...(color === undefined ? {} : { color }), ...(icon === undefined ? {} : { icon }) });
}
export function setTagIcon(tags: SavedSessionTags, id: string, icon: SessionIcon | undefined): SavedSessionTags {
    if (!isSessionTagId(id)) return tags;
    const parsed = icon === undefined ? undefined : parseSessionIcon(icon);
    if (icon !== undefined && parsed === undefined) return tags;
    const color = Object.hasOwn(tags.sessions, id) ? tags.sessions[id]?.color : undefined;
    const recent = parsed === undefined ? tags.recent : [parsed, ...tags.recent.filter((item) => JSON.stringify(item) !== JSON.stringify(parsed))].slice(0, MAX_RECENT_SESSION_ICONS);
    return update(tags, id, { ...(color === undefined ? {} : { color }), ...(parsed === undefined ? {} : { icon: parsed }) }, recent);
}

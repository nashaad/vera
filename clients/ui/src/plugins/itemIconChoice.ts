const NAMED_PICTURES = [
    "arc",
    "arc-health",
    "artifacts",
    "browser-annotate",
    "btw",
    "budget",
    "builtin-browser",
    "cache",
    "command-hooks",
    "context",
    "create-agent",
    "create-skill",
    "customize",
    "deepwiki",
    "diff",
    "discover",
    "feedback",
    "help",
    "local-html-preview",
    "mcp",
    "monitor",
    "notes",
    "projects",
    "reasoning-cycle",
    "session-identity",
    "slack",
    "vera-help",
    "view-image",
    "vscode-theme-import",
    "web-search",
    "whiteboard",
] as const;

const FALLBACK_PICTURES = [
    "built-in-1",
    "built-in-2",
    "built-in-3",
    "built-in-4",
    "built-in-5",
    "built-in-6",
    "built-in-7",
    "built-in-8",
] as const;

export const ITEM_PICTURES = [...NAMED_PICTURES, ...FALLBACK_PICTURES] as const;

export type ItemPicture = (typeof ITEM_PICTURES)[number];

const PICTURE_NAMES: ReadonlySet<string> = new Set(ITEM_PICTURES);

// Item ids whose picture has a different file name.
const PICTURE_ALIASES: ReadonlyMap<string, ItemPicture> = new Map([["excalidraw-whiteboard", "whiteboard"]]);

const VERA_PREFIX = /^vera\./;

export function normaliseItemName(name: string): string {
    return name
        .trim()
        .toLowerCase()
        .replace(VERA_PREFIX, "")
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length > 0)
        .join("-");
}

export function itemPicture(name: string): ItemPicture {
    const normalised = normaliseItemName(name);
    const aliased = PICTURE_ALIASES.get(normalised);
    if (aliased !== undefined) return aliased;
    if (PICTURE_NAMES.has(normalised)) return normalised as ItemPicture;
    return fallbackPicture(normalised);
}

function fallbackPicture(normalised: string): ItemPicture {
    const index = stableHash(normalised) % FALLBACK_PICTURES.length;
    return FALLBACK_PICTURES[index] ?? FALLBACK_PICTURES[0];
}

// FNV-1a, 32-bit: the same text always gives the same number.
function stableHash(text: string): number {
    let hash = 0x811c9dc5;
    for (let position = 0; position < text.length; position++) {
        hash ^= text.charCodeAt(position);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

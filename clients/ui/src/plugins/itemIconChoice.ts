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
    "check-docs",
    "word-count",
    "desktop-trial",
    "trip-planner",
    "release-notes",
    "weekly-review",
    "meeting-notes",
    "publish-post",
    "github",
    "linear",
    "notion",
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
    "theme",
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
    "built-in-9",
] as const;

export const ITEM_PICTURES = [...NAMED_PICTURES, ...FALLBACK_PICTURES] as const;

export type ItemPicture = (typeof ITEM_PICTURES)[number];

const PICTURE_NAMES: ReadonlySet<string> = new Set(ITEM_PICTURES);

// Item ids whose picture has a different file name.
const PICTURE_ALIASES: ReadonlyMap<string, ItemPicture> = new Map([["excalidraw-whiteboard", "whiteboard"]]);

// Words a name can carry when it has no picture of its own. Whole words only, in the name's own order.
const WORD_PICTURES: ReadonlyMap<string, ItemPicture> = new Map([
    ["deepwiki", "deepwiki"],
    ["theme", "theme"],
    ["themes", "theme"],
    ["release", "release-notes"],
    ["changelog", "release-notes"],
    ["weekly", "weekly-review"],
    ["calendar", "weekly-review"],
    ["meeting", "meeting-notes"],
    ["transcript", "meeting-notes"],
    ["trip", "trip-planner"],
    ["travel", "trip-planner"],
    ["trial", "desktop-trial"],
    ["docs", "check-docs"],
    ["publish", "publish-post"],
    ["post", "publish-post"],
    ["blog", "publish-post"],
    ["linear", "linear"],
    ["github", "github"],
    ["notion", "notion"],
    ["slack", "slack"],
]);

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
    return wordPicture(normalised) ?? fallbackPicture(normalised);
}

function wordPicture(normalised: string): ItemPicture | undefined {
    for (const word of normalised.split("-")) {
        const picture = WORD_PICTURES.get(word);
        if (picture !== undefined) return picture;
    }
    return undefined;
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

export interface DiscoveryLayout {
    treeWidth: number;
    splitWidth: number;
    treeShare: number;
    showTree: boolean;
    showList: boolean;
    arrange: "auto" | "side" | "stacked";
}

const KEYS = ["treeWidth", "splitWidth", "treeShare", "showTree", "showList", "arrange"] as const;
const ARRANGEMENTS = ["auto", "side", "stacked"] as const;

// The dividers use these too, so a width or share they allow is one a save accepts.
export const WIDTH_LIMITS = { minimum: 200, maximum: 1200 } as const;
export const SHARE_LIMITS = { minimum: 18, maximum: 65 } as const;

export const DEFAULT_DISCOVERY_LAYOUT: DiscoveryLayout = {
    treeWidth: 264,
    splitWidth: 480,
    treeShare: 45,
    showTree: true,
    showList: true,
    arrange: "auto",
};

function isWidth(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= WIDTH_LIMITS.minimum && (value as number) <= WIDTH_LIMITS.maximum;
}

function isShare(value: unknown): value is number {
    return typeof value === "number" && value >= SHARE_LIMITS.minimum && value <= SHARE_LIMITS.maximum;
}

function isDiscoveryLayout(value: unknown): value is DiscoveryLayout {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const exactKeys = keys.length === KEYS.length && KEYS.every(key => keys.includes(key));
    const sizes = isWidth(record.treeWidth) && isWidth(record.splitWidth) && isShare(record.treeShare);
    const parts = typeof record.showTree === "boolean" && typeof record.showList === "boolean";
    const someShown = record.showTree === true || record.showList === true;
    return exactKeys && sizes && parts && someShown && ARRANGEMENTS.includes(record.arrange as never);
}

export function parseDiscoveryLayout(value: unknown): DiscoveryLayout {
    if (!isDiscoveryLayout(value)) throw new Error("Invalid Discovery layout");
    return { ...value };
}

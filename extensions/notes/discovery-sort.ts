export const sortLabels = {
    relevance: "Relevance",
    titleAsc: "Name A to Z",
    titleDesc: "Name Z to A",
    sizeAsc: "Smallest first",
    sizeDesc: "Largest first",
    modifiedDesc: "Recently modified",
    modifiedAsc: "Oldest modified",
    createdDesc: "Recently created",
    createdAsc: "Oldest created",
} as const;

export type DiscoverySort = keyof typeof sortLabels;

export function isDiscoverySort(value: unknown): value is DiscoverySort {
    return typeof value === "string" && Object.hasOwn(sortLabels, value);
}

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

// The id tiebreak runs in the sort's direction so each order is one walk of its index.
export const noteOrder: Record<DiscoverySort, string> = {
    relevance: "d.updated_at DESC,d.id DESC",
    titleAsc: "d.title COLLATE NOCASE ASC,d.id ASC",
    titleDesc: "d.title COLLATE NOCASE DESC,d.id DESC",
    sizeAsc: "d.bytes ASC,d.id ASC",
    sizeDesc: "d.bytes DESC,d.id DESC",
    modifiedDesc: "d.updated_at DESC,d.id DESC",
    modifiedAsc: "d.updated_at ASC,d.id ASC",
    createdDesc: "d.created_at DESC,d.id DESC",
    createdAsc: "d.created_at ASC,d.id ASC",
};

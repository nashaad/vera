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

// Tags are grouped by name, so each order reads aggregates over the tag's live notes.
// The name tiebreak keeps equal tags in A to Z order.
export const tagOrder: Record<DiscoverySort, string> = {
    relevance: "tag ASC",
    titleAsc: "tag ASC",
    titleDesc: "tag DESC",
    sizeAsc: "count(*) ASC,tag ASC",
    sizeDesc: "count(*) DESC,tag ASC",
    modifiedDesc: "max(documents.updated_at) DESC,tag ASC",
    modifiedAsc: "max(documents.updated_at) ASC,tag ASC",
    createdDesc: "max(documents.created_at) DESC,tag ASC",
    createdAsc: "max(documents.created_at) ASC,tag ASC",
};

// Pin rows come from note_pins p, live notes d and folders f. Pinned notes sort first
// (d.id IS NULL for folders, searches and notes that were deleted); the rest follow by name.
const pinName = "coalesce(d.title,f.title,p.label) COLLATE NOCASE";
const pinValueOrder = (value: string, direction: "ASC" | "DESC") =>
    `(d.id IS NULL),${value} ${direction},${pinName} ASC,p.id ASC`;
const pinNameOrder = (direction: "ASC" | "DESC") => `${pinName} ${direction},p.id ${direction}`;

export const pinOrder: Record<DiscoverySort, string> = {
    relevance: "p.rowid ASC",
    titleAsc: pinNameOrder("ASC"),
    titleDesc: pinNameOrder("DESC"),
    sizeAsc: pinValueOrder("d.bytes", "ASC"),
    sizeDesc: pinValueOrder("d.bytes", "DESC"),
    modifiedDesc: pinValueOrder("d.updated_at", "DESC"),
    modifiedAsc: pinValueOrder("d.updated_at", "ASC"),
    createdDesc: pinValueOrder("d.created_at", "DESC"),
    createdAsc: pinValueOrder("d.created_at", "ASC"),
};

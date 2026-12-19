// What the insert menu offers. A text item replaces the empty line; the table item opens the size grid.
export interface TextInsertItem {
    label: string;
    group: string;
    text: string;
    // Offset in `text` where the caret lands. Defaults to the end.
    caret?: number;
}

export interface TableInsertItem {
    label: string;
    group: string;
    table: true;
}

export type InsertItem = TextInsertItem | TableInsertItem;

export const arcInsertItems: InsertItem[] = [
    { label: "Heading 1", group: "Text", text: "# " },
    { label: "Heading 2", group: "Text", text: "## " },
    { label: "Heading 3", group: "Text", text: "### " },
    { label: "Bullet list", group: "List", text: "- " },
    { label: "Numbered list", group: "List", text: "1. " },
    { label: "Checklist", group: "List", text: "- [ ] " },
    { label: "Table", group: "Advanced", table: true },
    { label: "Link", group: "Advanced", text: "[](url)", caret: 1 },
    { label: "Code block", group: "Advanced", text: "```\n\n```", caret: 4 },
];

export interface MarkdownTable {
    text: string;
    // Start of the first header cell's text.
    caret: number;
}

export function markdownTable(columns: number, rows: number): MarkdownTable {
    // Every cell is as wide as its header, so the pipes line up in the source.
    const header = Array.from({ length: columns }, (_, index) => `Column ${index + 1}`);
    const separator = header.map((cell) => "-".repeat(cell.length));
    const empty = header.map((cell) => " ".repeat(cell.length));
    const lines = [header, separator, ...Array.from({ length: rows }, () => empty)];
    return { text: lines.map((cells) => `| ${cells.join(" | ")} |`).join("\n"), caret: 2 };
}

export function filterInsertItems(items: InsertItem[], query: string): InsertItem[] {
    const wanted = query.toLowerCase();
    return items.filter((item) => item.label.toLowerCase().includes(wanted));
}

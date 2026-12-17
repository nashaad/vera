export interface ArcFormat {
    readonly name: string;
    readonly before: string;
    readonly after: string;
    readonly path: string;
}

export const arcFormats: readonly ArcFormat[] = [
    { name: "Heading", before: "## ", after: "", path: "M4 5v14 M16 5v14 M4 12h12" },
    { name: "Bold", before: "**", after: "**", path: "M6 4h7a4 4 0 0 1 0 8H6z M6 12h8a4 4 0 0 1 0 8H6z" },
    { name: "Italic", before: "_", after: "_", path: "M11 4h8 M5 20h8 M15 4 9 20" },
    { name: "Bullet list", before: "- ", after: "", path: "M3 6h1 M8 6h13 M3 12h1 M8 12h13 M3 18h1 M8 18h13" },
    { name: "Checklist", before: "- [ ] ", after: "", path: "m2 7 2 2 4-5 M11 7h10 M3 17h4 M11 17h10" },
    { name: "Code", before: "`", after: "`", path: "m8 6-6 6 6 6 M16 6l6 6-6 6" },
    { name: "Link", before: "[", after: "](https://)", path: "m10 14 4-4 M8 16l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0 M16 8l1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" },
];

export interface FormatEdit {
    // The replaced range in the old text, the text that replaces it, and the selection after the edit.
    readonly from: number;
    readonly to: number;
    readonly insert: string;
    readonly selectionStart: number;
    readonly selectionEnd: number;
}

// Wrapping formats (after is set) wrap the selection. Line formats prefix every line the selection touches.
export function formatEdit(value: string, start: number, end: number, format: ArcFormat): FormatEdit {
    const { name, before, after } = format;
    const from = after ? start : start ? value.lastIndexOf("\n", start - 1) + 1 : 0;
    const newline = value.indexOf("\n", end);
    const to = after || newline < 0 ? (after ? end : value.length) : newline;
    const inner = value.slice(from, to) || (after ? name === "Link" ? "Link text" : "text" : "");
    const insert = after ? before + inner + after : inner.split("\n").map((line) => before + line).join("\n");
    let selectionStart = start + before.length;
    let selectionEnd = after ? selectionStart + inner.length : selectionStart;
    if (!after && start !== end) { selectionStart = from; selectionEnd = from + insert.length; }
    if (name === "Link" && start !== end) { selectionStart = end + 3; selectionEnd = selectionStart + 8; }
    return { from, to, insert, selectionStart, selectionEnd };
}

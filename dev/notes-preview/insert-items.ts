import type {InsertItem} from "@corvines/markdown-editor";

// Order is the menu order: Text, List, Advanced.
export const notesInsertItems: InsertItem[] = [
    {label: "Heading 1", group: "Text", text: "# "},
    {label: "Heading 2", group: "Text", text: "## "},
    {label: "Heading 3", group: "Text", text: "### "},
    {label: "Quote", group: "Text", text: "> "},
    {label: "Divider", group: "Text", text: "---"},
    {label: "Bullet list", group: "List", text: "- "},
    {label: "Numbered list", group: "List", text: "1. "},
    {label: "Checklist", group: "List", text: "- [ ] "},
    {label: "Image", group: "Advanced", text: "![]()"},
    {label: "Link", group: "Advanced", text: "[](url)", caret: 1},
    {label: "Code block", group: "Advanced", text: "```\n\n```", caret: 4},
    {label: "Table", group: "Advanced", table: true},
    {label: "Columns", group: "Advanced", text: "> [!col]\n>> [!col-md]\n>> Left column\n>\n>> [!col-md]\n>> Right column"},
];

export interface ReparseCase {
    name: string;
    head: string;
    incoming: string;
    result: string;
    failures: Array<{ kind: "structural_line" | "unbalanced_fence" | "duplicate_id"; line?: number; text?: string; id?: string; count?: number; allowed?: number }>;
}

export const reparseCases: ReparseCase[] = [
    {
        name: "retained structures and imported duplicates",
        head: "# Plan\nFirst ^same\nSecond ^same\n- One\n",
        incoming: "# Plan\nFirst ^same\nSecond ^same\n- Two\n",
        result: "# Plan\nFirst ^same\nSecond ^same\n- One\n- Two\n",
        failures: [],
    },
    {
        name: "new heading",
        head: "# Original\n",
        incoming: "# Incoming\n",
        result: "# New\n",
        failures: [{ kind: "structural_line", line: 1, text: "# New" }],
    },
    {
        name: "changed list indentation",
        head: "- One\n",
        incoming: "- One\n",
        result: "  - One\n",
        failures: [{ kind: "structural_line", line: 1, text: "  - One" }],
    },
    {
        name: "new fence delimiters",
        head: "```\ntext\n```\n",
        incoming: "```\ntext\n```\n",
        result: "~~~\ntext\n~~~\n",
        failures: [{ kind: "structural_line", line: 1, text: "~~~" }, { kind: "structural_line", line: 3, text: "~~~" }],
    },
    {
        name: "new callout header",
        head: "> [!note]\n",
        incoming: "> [!note]\n",
        result: "> [!warning]\n",
        failures: [{ kind: "structural_line", line: 1, text: "> [!warning]" }],
    },
    {
        name: "new standalone ID line",
        head: "Paragraph ^id\n",
        incoming: "Paragraph ^id\n",
        result: "Paragraph\n\n^id\n",
        failures: [{ kind: "structural_line", line: 3, text: "^id" }],
    },
    {
        name: "unbalanced fence",
        head: "```\ntext\n```\n",
        incoming: "```\ntext\n```\n",
        result: "```\ntext\n",
        failures: [{ kind: "unbalanced_fence" }],
    },
    {
        name: "increased ID count",
        head: "One ^id\n",
        incoming: "Two ^id\n",
        result: "One ^id\nTwo ^id\n",
        failures: [{ kind: "duplicate_id", id: "id", count: 2, allowed: 1 }],
    },
];

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forceParsing } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { getText, mountEditor, type EditorOptions } from "../src";
import { installDOM } from "./dom";

let restoreDOM: () => void;
let views: EditorView[];

beforeEach(() => {
    restoreDOM = installDOM();
    views = [];
});

afterEach(() => {
    for (const view of views) view.destroy();
    restoreDOM();
});

function editor(text: string, options: Omit<EditorOptions, "text"> = {}): EditorView {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = mountEditor(parent, { ...options, text });
    views.push(view);
    return view;
}

function parse(view: EditorView): void {
    expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
}

function syntax(view: EditorView, line: number): Element[] {
    const element = view.dom.querySelectorAll(".cm-line")[line - 1];
    expect(element).toBeDefined();
    return Array.from(element!.querySelectorAll('[class*="cm-notes-syntax-"]'));
}

const examples: ReadonlyArray<readonly [string, readonly string[], string]> = [
    ["JavaScript", ["js", "mjs", "cjs", "javascript"], "const crow = 'sail';"],
    ["JSX", ["jsx"], "const crow = <div>nest</div>;"],
    ["TypeScript", ["ts", "mts", "cts", "typescript"], "const crow: string = 'sail';"],
    ["TSX", ["tsx"], "const crow: string = <div>nest</div>;"],
    ["JSON", ["json", "jsonc"], '{"crow": "sail"}'],
    ["HTML", ["html", "xml"], '<div class="crow">sail</div>'],
    ["CSS", ["css"], 'div { color: "red"; }'],
    ["Python", ["py", "python"], 'def crow(): return "sail"'],
    ["shell", ["sh", "bash", "zsh", "shell", "console"], 'echo "sail"'],
    ["YAML", ["yaml", "yml"], 'crow: "sail"'],
    ["SQL", ["sql"], "SELECT 'sail'"],
    ["Go", ["go", "golang"], 'func crow() string { return "sail" }'],
    ["Rust", ["rs", "rust"], 'fn crow() { let sail = "north"; }'],
    ["diff", ["diff", "patch"], "+crow sails north"],
];

describe("fenced code highlighting", () => {
    for (const [language, aliases, code] of examples) {
        for (const alias of aliases) {
            test(`@core ${language} fence ${alias} highlights code`, () => {
                const raw = `intro\n\n\`\`\`${alias} title\n${code}\n\`\`\`\n`;
                const view = editor(raw);
                parse(view);
                expect(syntax(view, 4).length).toBeGreaterThan(0);
                expect(getText(view)).toBe(raw);
            });
        }
    }

    test("@core Rust stream tokens use the syntax palette", () => {
        const raw = [
            "intro", "", "```rust", "// crew", "fn sail() {", "    let depth: u32 = 3;", '    let name = "crow";', "}", "```", "",
        ].join("\n");
        const view = editor(raw);
        parse(view);
        for (const [line, text, category] of [
            [4, "// crew", "comment"],
            [5, "fn", "keyword"],
            [5, "sail", "function"],
            [6, "depth", "function"],
            [6, "u32", "type"],
            [6, "3", "number"],
            [7, '"crow"', "string"],
        ] as const) {
            const token = syntax(view, line).find(element => element.textContent === text);
            expect(token?.classList.contains(`cm-notes-syntax-${category}`)).toBe(true);
        }
    });

    test("@core Go stream tokens use the available syntax palette", () => {
        const raw = [
            "intro", "", "```go", "// crew", 'func sail() { var depth int = 3; var name = "crow" }', "```", "",
        ].join("\n");
        const view = editor(raw);
        parse(view);
        for (const [line, text, category] of [
            [4, "// crew", "comment"],
            [5, "func", "keyword"],
            [5, "int", "keyword"],
            [5, "3", "number"],
            [5, '"crow"', "string"],
        ] as const) {
            const token = syntax(view, line).find(element => element.textContent === text);
            expect(token?.classList.contains(`cm-notes-syntax-${category}`)).toBe(true);
        }
        expect(syntax(view, 5).some(element => element.textContent === "sail")).toBe(false);
        expect(syntax(view, 5).some(element => element.classList.contains("cm-notes-syntax-type"))).toBe(false);
    });

    test("@core accepts case-insensitive fence languages", () => {
        const view = editor("intro\n\n```JaVaScRiPt title\nconst crow = 'sail';\n```\n");
        parse(view);
        expect(syntax(view, 4).length).toBeGreaterThan(0);
    });

    test("@core unknown and unclosed fences remain plain until closed", () => {
        const unknown = editor("intro\n\n```unknown\nconst crow = 'sail';\n```\n");
        parse(unknown);
        expect(syntax(unknown, 4)).toHaveLength(0);
        const unclosed = editor("intro\n\n```js\nconst crow = 'sail';\n");
        parse(unclosed);
        expect(syntax(unclosed, 4)).toHaveLength(0);
        unclosed.dispatch({ changes: { from: unclosed.state.doc.length, insert: "```\n" } });
        parse(unclosed);
        expect(syntax(unclosed, 4).length).toBeGreaterThan(0);
        unclosed.dispatch({ changes: { from: unclosed.state.doc.length - 4, to: unclosed.state.doc.length } });
        parse(unclosed);
        expect(syntax(unclosed, 4)).toHaveLength(0);
    });

    test("@core edits recolor code without styling markdown", () => {
        const view = editor("# Heading\n\n**bold**\n\n```js\ncrow\n```\n");
        parse(view);
        expect(syntax(view, 1)).toHaveLength(0);
        expect(syntax(view, 3)).toHaveLength(0);
        expect(syntax(view, 6)).toHaveLength(0);
        const start = view.state.doc.line(6).from;
        view.dispatch({ changes: { from: start, to: start + 4, insert: "const crow = 'sail';" } });
        parse(view);
        expect(syntax(view, 6).length).toBeGreaterThan(0);
        expect(syntax(view, 1)).toHaveLength(0);
        expect(syntax(view, 3)).toHaveLength(0);
    });

    test("@core highlights source and read-only views", () => {
        const raw = "# Heading\n\n```js\nconst crow = 'sail';\n```\n";
        for (const options of [{ source: true }, { readOnly: true }, { source: true, readOnly: true }]) {
            const view = editor(raw, options);
            parse(view);
            expect(syntax(view, 1)).toHaveLength(0);
            expect(syntax(view, 4).length).toBeGreaterThan(0);
            expect(getText(view)).toBe(raw);
        }
    });

    test("@core keeps a registered widget for a highlighted language", () => {
        const raw = "intro\n\n```js\nconst crow = 'sail';\n```\n";
        const view = editor(raw, { widgets: { js: () => {
            const element = document.createElement("span");
            element.className = "crow-widget";
            return element;
        } } });
        parse(view);
        expect(view.dom.querySelector(".crow-widget")).not.toBeNull();
        expect(getText(view)).toBe(raw);
    });

    test("@core saves typing in a fence byte for byte", () => {
        const directory = mkdtempSync(join(tmpdir(), "notes-highlight-"));
        try {
            const path = join(directory, "crow.md");
            const raw = "intro\r\n\r\n```js\r\nconst crow = 'sail';  \r\n```\r\n";
            writeFileSync(path, raw);
            const view = editor(readFileSync(path, "utf8"));
            parse(view);
            const offset = view.state.doc.line(4).from + "const ".length;
            view.dispatch({ changes: { from: offset, insert: "black_" } });
            writeFileSync(path, getText(view));
            expect(readFileSync(path)).toEqual(Buffer.from(raw.replace("const crow", "const black_crow")));
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});

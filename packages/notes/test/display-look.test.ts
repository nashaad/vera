import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forceParsing } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { getText, mountEditor, type EditorOptions } from "../src";
import { installDOM } from "./dom";

let restore: () => void;
let views: EditorView[];

beforeEach(() => {
    restore = installDOM();
    views = [];
});

afterEach(() => {
    for (const view of views) view.destroy();
    restore();
});

function editor(text: string, options: Omit<EditorOptions, "text"> = {}): EditorView {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = mountEditor(parent, { ...options, text });
    views.push(view);
    expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
    return view;
}

function line(view: EditorView, number: number): HTMLElement {
    const element = view.dom.querySelectorAll<HTMLElement>(".cm-line")[number - 1];
    if (!element) throw new Error(`Missing line ${number}`);
    return element;
}

test("@core task button exposes its checked state and does not change other bytes", () => {
    const text = "intro\r\n- [ ] chart  \r\n- [x] sails\r\n";
    const view = editor(text);
    const boxes = view.dom.querySelectorAll<HTMLButtonElement>(".cm-note-checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes[0]?.getAttribute("role")).toBe("checkbox");
    expect(boxes[0]?.getAttribute("aria-checked")).toBe("false");
    expect(boxes[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(boxes[1]?.getAttribute("aria-checked")).toBe("true");
    expect(boxes[1]?.getAttribute("aria-pressed")).toBe("true");
    boxes[0]?.click();
    expect(getText(view)).toBe(text.replace("[ ]", "[x]"));
});

test("@core wiki links reveal their source on the selected line", () => {
    const text = "intro\n[[Crow]] [[Crow|captain]] [[Crow#^nest-1]] [[Crow#Mast]]\nend";
    const view = editor(text);
    expect(line(view, 2).textContent).toBe("Crow captain Crow Crow#Mast");
    expect(Array.from(line(view, 2).querySelectorAll(".cm-note-link"), item => item.textContent)).toEqual([
        "Crow", "captain", "Crow", "Crow#Mast",
    ]);
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 4 } });
    expect(line(view, 2).textContent).toBe("[[Crow]] [[Crow|captain]] [[Crow#^nest-1]] [[Crow#Mast]]");
    view.dispatch({ selection: { anchor: 0 } });
    expect(line(view, 2).textContent).toBe("Crow captain Crow Crow#Mast");
    expect(getText(view)).toBe(text);
});

test("@core wiki decorations respect code, embeds, escapes and ordinary Markdown links", () => {
    const text = [
        "intro",
        String.raw`[[Crow\#Mast]] [[Crow\|Map|chart]] [[Crow\]Nest]]`,
        String.raw`\[[escaped]] ![[embed]] ` + "`[[code]]` [[[markdown]]](https://example.test)",
        "```text",
        "[[fenced]]",
        "```",
    ].join("\n");
    const view = editor(text);
    expect(line(view, 2).textContent).toBe("Crow#Mast chart Crow]Nest");
    expect(line(view, 3).querySelectorAll(".cm-note-wiki")).toHaveLength(0);
    expect(line(view, 5).querySelectorAll(".cm-note-wiki")).toHaveLength(0);
    expect(getText(view)).toBe(text);
});

test("@core callout titles and aliases use five tones without editing source", () => {
    const text = [
        "intro",
        "> [!note] Chart",
        "> [!hint]+ Sail",
        "> [!caution]- Reef",
        "> [!error] Storm",
        "> [!cite] Old log",
        "> [!unknown]",
        "end",
    ].join("\n");
    const view = editor(text);
    const expected = [
        [2, "note", "Chart"], [3, "tip", "Sail"], [4, "warning", "Reef"],
        [5, "danger", "Storm"], [6, "quote", "Old log"], [7, "note", "Unknown"],
    ] as const;
    for (const [number, tone, title] of expected) {
        expect(line(view, number).classList.contains(`cm-note-callout-${tone}`)).toBe(true);
        expect(line(view, number).textContent).toBe(title);
        expect(line(view, number).querySelector(".cm-note-callout-title")?.textContent).toBe(title);
    }
    view.dispatch({ selection: { anchor: view.state.doc.line(4).from + 4 } });
    expect(line(view, 4).textContent).toBe("> [!caution]- Reef");
    expect(getText(view)).toBe(text);
});

test("nested quotes retain their depth up to three bars", () => {
    const text = "intro\n> one\n> > two\n> > > three\n> > > > four\n>\n> one again\n\nafter";
    const view = editor(text);
    for (const [number, two, three] of [
        [2, false, false], [3, true, false], [4, true, true],
        [5, true, true], [7, false, false],
    ] as const) {
        expect(line(view, number).classList.contains("cm-note-quote")).toBe(true);
        expect(line(view, number).classList.contains("cm-note-quote-depth-2")).toBe(two);
        expect(line(view, number).classList.contains("cm-note-quote-depth-3")).toBe(three);
    }
    expect(getText(view)).toBe(text);
});

test("@core source mode retains raw task, link and callout text", () => {
    const text = "intro\n- [ ] task\n[[Crow#^nest|sail]]\n> [!warning] Reef";
    const view = editor(text, { source: true });
    expect(view.dom.querySelector(".cm-note-checkbox")).toBeNull();
    expect(view.dom.querySelector(".cm-note-link")).toBeNull();
    expect(view.dom.querySelector(".cm-note-callout")).toBeNull();
    expect(view.dom.querySelector(".cm-content")?.textContent).toBe(text.replaceAll("\n", ""));
    expect(getText(view)).toBe(text);
});

test("@core display decorations preserve untouched file bytes on save", () => {
    const directory = mkdtempSync(join(tmpdir(), "notes-look-"));
    const path = join(directory, "crow.md");
    const text = "\uFEFFCrow  \r\n- [ ] chart\t\r\n[[Crow#^nest|label]]\r\n> [!warning]+ Reef  \r\n\r\ntarget remains\r\n";
    try {
        writeFileSync(path, text);
        const view = editor(readFileSync(path, "utf8"));
        const at = view.state.doc.toString().indexOf("target");
        view.dispatch({ changes: { from: at, to: at + 6, insert: "word" } });
        writeFileSync(path, getText(view));
        expect(readFileSync(path)).toEqual(Buffer.from(text.replace("target", "word")));
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

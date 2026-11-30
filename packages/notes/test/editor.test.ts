import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redo, undo } from "@codemirror/commands";
import { forceParsing, syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { applyRemoteChange, getText, mountEditor, notesExtensions, refreshImageSources, type EditorOptions } from "../src";
import { installDOM } from "./dom";

let restoreDOM: () => void;
let views: EditorView[];

beforeEach(() => {
    restoreDOM = installDOM();
    views = [];
});

afterEach(() => {
    for (const view of views) {
        view.destroy();
    }
    restoreDOM();
});

function editor(text: string, options: Omit<EditorOptions, "text"> = {}): EditorView {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = mountEditor(parent, { ...options, text });
    views.push(view);
    return view;
}

function key(view: EditorView, name: string): boolean {
    const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true });
    return runScopeHandlers(view, event, "editor");
}

describe("notes editor", () => {
    test("@core saves only the edited word across raw markdown fixtures", () => {
        const directory = mkdtempSync(join(tmpdir(), "notes-editor-"));
        const common = [
            "# Crow notes  ",
            "",
            "",
            "\t- first  ",
            "\t  - nested before target after\t",
            "> [!tip] Callout",
            "> text  ",
            "| a | b |",
            "| --- | --- |",
            "| one | two |",
            "```md",
            "content  ",
            "```",
            "",
        ];
        const fixtures = [
            common.join("\n"),
            common.join("\r\n"),
            common.join("\r"),
            `${common.slice(0, 4).join("\r\n")}\n${common.slice(4).join("\n")}no final newline`,
            `\uFEFF🪶 ${common.join("\r\n")}last line`,
        ];
        try {
            for (const [index, raw] of fixtures.entries()) {
                const path = join(directory, `${index}.md`);
                writeFileSync(path, raw, "utf8");
                const view = editor(readFileSync(path, "utf8"));
                const position = view.state.doc.toString().indexOf("target");
                expect(position).toBeGreaterThanOrEqual(0);
                view.dispatch({ changes: { from: position, to: position + 6, insert: "replaced" } });
                writeFileSync(path, getText(view), "utf8");
                expect(readFileSync(path)).toEqual(Buffer.from(raw.replace("target", "replaced"), "utf8"));
            }
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    test("@core selects the loaded line separator and retains final newline state", () => {
        for (const [raw, separator] of [
            ["a\nb\n", "\n"],
            ["a\r\nb\r\n", "\r\n"],
            ["a\rb", "\r"],
            ["a\r\nb\nc", "\n"],
            ["no final newline", "\n"],
        ]) {
            const view = editor(raw!);
            expect(view.state.lineBreak).toBe(separator!);
            expect(getText(view)).toBe(raw!);
        }
    });

    test("@core Enter and Backspace do not rewrite lists or trailing whitespace", () => {
        for (const ending of ["\n", "\r\n"]) {
            const view = editor(`- item  ${ending}  - nested\t  `);
            const position = view.state.doc.line(2).to;
            view.dispatch({ selection: EditorSelection.cursor(position) });
            expect(key(view, "Enter")).toBe(true);
            expect(getText(view)).toBe(`- item  ${ending}  - nested\t  ${ending}`);
            expect(key(view, "Backspace")).toBe(true);
            expect(getText(view)).toBe(`- item  ${ending}  - nested\t  `);
            view.dispatch({ selection: EditorSelection.cursor(view.state.doc.line(2).from + 2) });
            expect(key(view, "Backspace")).toBe(true);
            expect(getText(view)).toBe(`- item  ${ending} - nested\t  `);
        }
    });

    test("@core remote spans map cursor and leave local undo and redo intact", () => {
        const events: string[] = [];
        const view = editor("alpha\r\nbeta\r\ngamma\r\n", { onChange: text => events.push(text) });
        const second = view.state.doc.line(2);
        view.dispatch({
            changes: { from: second.from, to: second.to, insert: "BETA" },
            selection: { anchor: second.to },
        });
        const before = getText(view);
        const cursor = view.state.selection.main.head;
        applyRemoteChange(view, [
            { from: before.indexOf("gamma"), to: before.indexOf("gamma") + 5, insert: "GAMMA!" },
            { from: 0, to: 5, insert: "ALPHA!" },
        ]);
        expect(getText(view)).toBe("ALPHA!\r\nBETA\r\nGAMMA!\r\n");
        expect(view.state.selection.main.head).toBe(cursor + 1);
        expect(events).toHaveLength(1);
        expect(undo(view)).toBe(true);
        expect(getText(view)).toBe("ALPHA!\r\nbeta\r\nGAMMA!\r\n");
        expect(redo(view)).toBe(true);
        expect(getText(view)).toBe("ALPHA!\r\nBETA\r\nGAMMA!\r\n");
    });

    test("@core remote spans preserve a changed CRLF boundary and reject overlaps", () => {
        const view = editor("a\r\nb\r\nc");
        view.dispatch({ changes: { from: view.state.doc.line(2).from, to: view.state.doc.line(2).to, insert: "B" } });
        applyRemoteChange(view, [{ from: 1, to: 2, insert: "" }, { from: 6, to: 7, insert: "C" }]);
        expect(getText(view)).toBe("a\nB\r\nC");
        expect(view.state.doc.lines).toBe(3);
        expect(view.state.lineBreak).toBe("\n");
        expect(undo(view)).toBe(true);
        expect(getText(view)).toBe("a\nb\r\nC");
        expect(redo(view)).toBe(true);
        expect(getText(view)).toBe("a\nB\r\nC");
        expect(() => applyRemoteChange(view, [
            { from: 0, to: 2, insert: "x" },
            { from: 1, to: 3, insert: "y" },
        ])).toThrow(RangeError);
        expect(getText(view)).toBe("a\nB\r\nC");
    });

    test("@core exposes extensions for independently created CodeMirror states", () => {
        const text = "alpha\r\nbeta";
        const state = EditorState.create({ doc: text, extensions: notesExtensions({ text, source: true }) });
        expect(state.lineBreak).toBe("\r\n");
        expect(state.sliceDoc()).toBe(text);
    });

    test("@core live preview shows markdown blocks without changing source", () => {
        const raw = [
            "intro",
            "",
            "> [!tip] Callout",
            "> content",
            "",
            "![map](https://example.test/map.png)",
            "",
            "| item | count |",
            "| --- | --- |",
            "| map | 2 |",
            "",
            "---",
            "",
            "```js",
            "const map = 2;",
            "```",
            "",
        ].join("\n");
        const view = editor(raw);
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        expect(view.dom.querySelector(".cm-note-callout")).not.toBeNull();
        expect(view.dom.querySelector<HTMLImageElement>(".cm-note-image")?.alt).toBe("map");
        expect(view.dom.querySelector(".cm-note-table")).not.toBeNull();
        expect(view.dom.querySelector(".cm-note-rule")).not.toBeNull();
        expect(view.dom.querySelector(".cm-note-code-block")).not.toBeNull();
        expect(getText(view)).toBe(raw);
    });

    test("@core image resolver handles markdown paths and preserves the default fallback", () => {
        const raw = 'intro\n![crow\\] map](<maps/crow map.png> "title")\n![nest](maps/nest.png)\n![fallback](fallback.png)\n';
        const calls: string[][] = [];
        const view = editor(raw, {
            imageResolver: (src, alt) => {
                calls.push([src, alt]);
                if (src === "fallback.png") return null;
                const element = document.createElement("span");
                element.className = "resolved-image";
                element.textContent = `${alt}: ${src}`;
                return element;
            },
        });
        expect(calls).toContainEqual(["maps/crow map.png", "crow] map"]);
        expect(calls).toContainEqual(["maps/nest.png", "nest"]);
        expect(view.dom.querySelectorAll(".resolved-image")).toHaveLength(2);
        expect(view.dom.querySelector<HTMLImageElement>(".cm-note-image")?.getAttribute("src")).toBe("fallback.png");
        expect(getText(view)).toBe(raw);
        const defaultView = editor("intro\n![crow](crow.png)");
        expect(defaultView.dom.querySelector<HTMLImageElement>(".cm-note-image")?.getAttribute("src")).toBe("crow.png");
    });

    test("@core image resolver handles Markdown reference definitions", () => {
        const raw = "intro\n![Crow][map]\n![Coast][]\n![Nest]\n\n[map]: <images/crow map.png>\n[coast]: ./coast.png\n[nest]: nest.png\n";
        const view = editor(raw, {
            imageResolver: (src, alt) => {
                const element = document.createElement("span");
                element.className = "resolved-image";
                element.textContent = `${alt}: ${src}`;
                return element;
            },
        });
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        expect(Array.from(view.dom.querySelectorAll(".resolved-image"), element => element.textContent)).toEqual([
            "Crow: images/crow map.png", "Coast: ./coast.png", "Nest: nest.png",
        ]);
        expect(getText(view)).toBe(raw);
    });

    test("@core image refresh updates placeholders without changing text, selection or undo", () => {
        const raw = "intro\r\n![crow](maps/crow.png)\r\n";
        let linked = false;
        let changes = 0;
        const view = editor(raw, {
            onChange: () => changes++,
            imageResolver: (src, alt) => {
                const element = document.createElement(linked ? "img" : "span");
                element.className = linked ? "linked-image" : "missing-image";
                if (element instanceof window.HTMLImageElement) {
                    element.src = `/images/${src}`;
                    element.alt = alt;
                } else element.textContent = `Missing: ${src}`;
                return element;
            },
        });
        expect(view.dom.querySelector(".missing-image")?.textContent).toBe("Missing: maps/crow.png");
        view.dispatch({ changes: { from: 0, to: 5, insert: "notes" }, selection: { anchor: 2 } });
        const before = getText(view);
        const selection = view.state.selection.main.head;
        linked = true;
        refreshImageSources(view);
        expect(view.dom.querySelector<HTMLImageElement>(".linked-image")?.alt).toBe("crow");
        expect(view.dom.querySelector(".missing-image")).toBeNull();
        expect(getText(view)).toBe(before);
        expect(view.state.selection.main.head).toBe(selection);
        expect(changes).toBe(1);
        expect(undo(view)).toBe(true);
        expect(getText(view)).toBe(raw);
        expect(redo(view)).toBe(true);
        expect(getText(view)).toBe(before);
    });

    test("@core image refresh updates block embeds without changing source", () => {
        const raw = "intro\n![[maps/crow.png]]\n";
        let linked = false;
        const view = editor(raw, {
            resolveEmbed: target => {
                const element = document.createElement("span");
                element.className = linked ? "linked-image" : "missing-image";
                element.textContent = `${linked ? "Linked" : "Missing"}: ${target}`;
                return element;
            },
        });
        expect(view.dom.querySelector(".missing-image")?.textContent).toBe("Missing: maps/crow.png");
        linked = true;
        refreshImageSources(view);
        expect(view.dom.querySelector(".linked-image")?.textContent).toBe("Linked: maps/crow.png");
        expect(getText(view)).toBe(raw);
    });

    test("@core task widgets track their position and respect read-only", () => {
        const view = editor("intro\n- [ ] task\n");
        const first = view.dom.querySelector<HTMLButtonElement>(".cm-note-checkbox");
        expect(first).not.toBeNull();
        view.dispatch({ changes: { from: 0, insert: "new\n" } });
        first!.click();
        expect(getText(view)).toBe("new\nintro\n- [ ] task\n");
        const moved = view.dom.querySelector<HTMLButtonElement>(".cm-note-checkbox");
        expect(moved).not.toBeNull();
        moved!.click();
        expect(getText(view)).toBe("new\nintro\n- [x] task\n");
        const locked = editor("intro\n- [ ] task", { readOnly: true });
        const checkbox = locked.dom.querySelector<HTMLButtonElement>(".cm-note-checkbox");
        expect(checkbox?.disabled).toBe(true);
        checkbox?.click();
        expect(getText(locked)).toBe("intro\n- [ ] task");
    });

    test("@core inline embeds and paragraph ID chips leave the source intact", () => {
        const raw = "intro\nSee ![[crow]] now ^crow-1\n`![[code]]`\n";
        const view = editor(raw, {
            resolveEmbed: target => {
                const element = document.createElement("span");
                element.className = "embed-widget";
                element.textContent = target;
                return element;
            },
        });
        expect(view.dom.querySelectorAll(".embed-widget")).toHaveLength(1);
        expect(view.dom.querySelector(".embed-widget")?.textContent).toBe("crow");
        expect(view.dom.querySelector(".cm-note-id")?.textContent).toBe("^crow-1");
        expect(getText(view)).toBe(raw);
        view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 8 } });
        expect(view.dom.querySelectorAll(".embed-widget")).toHaveLength(0);
        expect(getText(view)).toBe(raw);
    });

    test("@core resolves syntax only for block embed candidates", () => {
        const raw = `${Array.from({ length: 64 }, (_, index) => `line ${index}`).join("\n")}\n![[crow]]\n`;
        const positions: number[] = [];
        const targets: string[] = [];
        const initial = EditorState.create({ doc: "", extensions: notesExtensions({ text: "" }) });
        const prototype = Object.getPrototypeOf(syntaxTree(initial)) as ReturnType<typeof syntaxTree>;
        const resolveInner = prototype.resolveInner;
        prototype.resolveInner = function (position, side) {
            positions.push(position);
            return resolveInner.call(this, position, side);
        };
        try {
            EditorState.create({
                doc: raw,
                extensions: notesExtensions({
                    text: raw,
                    resolveEmbed: target => {
                        targets.push(target);
                        return null;
                    },
                }),
            });
        } finally {
            prototype.resolveInner = resolveInner;
        }
        expect(positions).toEqual([raw.indexOf("![[crow]]")]);
        expect(targets).toEqual(["crow"]);
    });

    test("@core embed resolvers do not render fenced code as embeds", () => {
        const raw = "intro\n```plain\n![[code]]\n```\n![[crow]]\n";
        const view = editor(raw, {
            resolveEmbed: target => {
                const element = document.createElement("div");
                element.className = "embed-widget";
                element.textContent = target;
                return element;
            },
        });
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        expect(view.dom.querySelectorAll(".embed-widget")).toHaveLength(1);
        expect(view.dom.querySelector(".embed-widget")?.textContent).toBe("crow");
        expect(getText(view)).toBe(raw);
    });

    test("@core fence widgets and embeds reveal source when selected", () => {
        const view = editor("intro\n```chart\nold\n```\n![[crow]]\n", {
            widgets: {
                chart: context => {
                    const button = document.createElement("button");
                    button.className = "chart-widget";
                    button.textContent = context.language;
                    button.onclick = () => context.replace(context.source.replace("old", "new"));
                    return button;
                },
            },
            resolveEmbed: target => {
                const element = document.createElement("span");
                element.className = "embed-widget";
                element.textContent = target;
                return element;
            },
        });
        const chart = view.dom.querySelector<HTMLButtonElement>(".chart-widget");
        expect(chart?.textContent).toBe("chart");
        expect(view.dom.querySelector(".embed-widget")?.textContent).toBe("crow");
        chart?.click();
        expect(getText(view)).toBe("intro\n```chart\nnew\n```\n![[crow]]\n");
        view.dom.querySelector<HTMLButtonElement>(".cm-note-edit-source")?.click();
        expect(view.dom.querySelector(".chart-widget")).toBeNull();
        expect(view.state.doc.line(3).text).toBe("new");
    });
});

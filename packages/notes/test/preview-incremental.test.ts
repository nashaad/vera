import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { forceParsing } from "@codemirror/language";
import { EditorState, Text, type RangeSet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getText, mountEditor, refreshImageSources, type EditorOptions } from "../src";
import { blockCandidates, updateBlockCandidates, type BlockCandidate } from "../src/block-candidates";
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

function embed(target: string): HTMLElement {
    const element = document.createElement("span");
    element.className = "test-embed";
    element.textContent = target;
    return element;
}

function lineLookups(run: () => void): number {
    const prototype = Text.prototype;
    const line = prototype.line;
    const lineAt = prototype.lineAt;
    let count = 0;
    prototype.line = function (number) { count++; return line.call(this, number); };
    prototype.lineAt = function (position) { count++; return lineAt.call(this, position); };
    try {
        run();
    } finally {
        prototype.line = line;
        prototype.lineAt = lineAt;
    }
    return count;
}

function candidatePositions(candidates: RangeSet<BlockCandidate>): unknown[] {
    const result: unknown[] = [];
    for (const cursor = candidates.iter(); cursor.value; cursor.next()) {
        const item = cursor.value;
        result.push([cursor.from, item.embed, item.tableOffset, item.fenceOffset, item.referenceOffset]);
    }
    return result;
}

describe("incremental preview", () => {
    test("@core repeated candidate lines share their immutable metadata", () => {
        const doc = Text.of(Array.from({ length: 4096 }, () => "]:"));
        const cursor = blockCandidates(doc).iter();
        const first = cursor.value;
        if (first === null) throw new Error("Expected a block candidate");
        let count = 0;
        while (cursor.value) {
            expect(cursor.value).toBe(first);
            count++;
            cursor.next();
        }
        expect(count).toBe(4096);
    });

    test("@core mapped candidates match a fresh scan across edits", () => {
        let state = EditorState.create({ doc: "head\n![[one]]\n| a | b |\n| --- | --- |\n```x\nbody\n```\n[id]: /image\nend\n" });
        let candidates = blockCandidates(state.doc);
        const inserts = ["", "x", "\n", "![[two]]", "| - |", "~~~", "]: /new", "abc\n\n"];
        let seed = 74391;
        const random = (maximum: number) => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed % maximum;
        };
        for (let index = 0; index < 300; index++) {
            const from = random(state.doc.length + 1);
            const to = Math.min(state.doc.length, from + random(5));
            const transaction = state.update({ changes: { from, to, insert: inserts[random(inserts.length)]! } });
            candidates = updateBlockCandidates(candidates, transaction);
            expect(candidatePositions(candidates)).toEqual(candidatePositions(blockCandidates(transaction.newDoc)));
            state = transaction.state;
        }
    });
    for (const action of ["typing", "caret"] as const) test(`@core ${action} has bounded line lookups in a large note`, () => {
        const paragraph = "A crow charts the coast and marks a route through the islands. ".repeat(4);
        const counts: number[] = [];
        for (const lines of [80, 1600]) {
            const text = Array.from({ length: lines }, (_, index) => `${index} ${paragraph}\n`).join("\n");
            if (lines === 1600) expect(Buffer.byteLength(text)).toBeGreaterThan(300 * 1024);
            const view = editor(text, { resolveEmbed: embed });
            const position = 12;
            counts.push(lineLookups(() => {
                if (action === "typing") view.dispatch({ changes: { from: position, insert: "x" }, selection: { anchor: position + 1 } });
                else view.dispatch({ selection: { anchor: position + 2 } });
            }));
            expect(getText(view)).toBe(action === "typing" ? `${text.slice(0, position)}x${text.slice(position)}` : text);
            expect(view.state.selection.main.head).toBe(position + (action === "typing" ? 1 : 2));
        }
        expect(counts[1]).toBeLessThan(500);
        expect(counts[1]!).toBeLessThan(counts[0]! + 100);
    });

    test("@core block candidates do not cause a scan of unrelated prose", () => {
        const blocks = Array.from({ length: 20 }, (_, index) =>
            `![[crow ${index}]]\n\n| Ship | Cargo |\n| --- | --- |\n| Crow | Gold |\n\n`,
        ).join("");
        const paragraph = "A crow charts the coast and marks a route through the islands. ".repeat(4);
        const counts: number[] = [];
        for (const lines of [80, 1600]) {
            const text = blocks + Array.from({ length: lines }, (_, index) => `${index} ${paragraph}\n`).join("\n");
            let resolved = 0;
            const view = editor(text, { resolveEmbed: target => { resolved++; return embed(target); } });
            expect(forceParsing(view, blocks.length, 2000)).toBe(true);
            resolved = 0;
            const position = blocks.length + 12;
            counts.push(lineLookups(() => {
                view.dispatch({ changes: { from: position, insert: "x" }, selection: { anchor: position + 1 } });
            }));
            expect(resolved).toBeGreaterThan(0);
        }
        expect(counts[1]).toBeLessThan(500);
        expect(counts[1]!).toBeLessThan(counts[0]! + 100);
    });

    test("moved embeds and fence widgets target their current source", () => {
        const raw = "intro\n\n```chart\nold\n```\n\n![[crow]]\n";
        const view = editor(raw, {
            resolveEmbed: embed,
            widgets: { chart: context => {
                const button = document.createElement("button");
                button.className = "test-chart";
                button.textContent = context.source;
                button.onclick = () => context.replace(context.source.replace("old", "new"));
                return button;
            } },
        });
        view.dispatch({ changes: { from: 0, insert: "prefix\n" } });
        view.dom.querySelector<HTMLButtonElement>(".test-chart")!.click();
        expect(getText(view)).toBe(`prefix\n${raw.replace("old", "new")}`);
        const wrapper = view.dom.querySelector(".test-embed")!.closest(".cm-note-block-widget")!;
        wrapper.querySelector<HTMLButtonElement>(".cm-note-edit-source")!.click();
        expect(view.state.selection.main.head).toBe(getText(view).indexOf("![[crow]]"));
        expect(view.dom.querySelector(".test-embed")).toBeNull();
    });

    test("an image stays visible and reveals its moved source after an edit", () => {
        const raw = "intro\n\n![crow](crow.png)\n\nafter\n";
        const view = editor(raw);
        view.dispatch({ changes: { from: 0, insert: "prefix\n" } });
        expect(view.dom.querySelector<HTMLImageElement>(".cm-note-image")?.getAttribute("src")).toBe("crow.png");
        const position = getText(view).indexOf("![crow]");
        view.dispatch({ selection: { anchor: position } });
        expect(view.state.selection.main.head).toBe(position);
        expect(getText(view)).toBe(`prefix\n${raw}`);
    });

    test("opening and closing a fence above an embed updates its preview", () => {
        const view = editor("intro\n\n![[crow]]\n\nafter\n", { resolveEmbed: embed });
        expect(view.dom.querySelector(".test-embed")).not.toBeNull();
        view.dispatch({ changes: { from: 6, insert: "```plain\n" } });
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        expect(view.dom.querySelector(".test-embed")).toBeNull();
        view.dispatch({ changes: { from: 15, insert: "```\n" } });
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        expect(view.dom.querySelector(".test-embed")).not.toBeNull();
    });

    test("a moved table enters source mode and returns to its grid", () => {
        const raw = "intro\n\n| Name | Count |\n| --- | --- |\n| crow | 2 |\n\nafter\n";
        const view = editor(raw);
        view.dispatch({ changes: { from: 0, insert: "prefix\n" } });
        const grid = view.dom.querySelector<HTMLElement>(".cm-note-table-grid")!;
        grid.querySelectorAll<HTMLElement>("th, td")[2]!.click();
        const button = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"))
            .find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === "Edit source");
        expect(button).toBeDefined();
        button!.click();
        expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
        const position = getText(view).indexOf("crow");
        view.dispatch({ changes: { from: position, to: position + 4, insert: "nest" }, selection: { anchor: position + 4 } });
        view.dispatch({ selection: { anchor: 0 } });
        expect(view.dom.querySelector(".cm-note-table-grid")?.textContent).toContain("nest");
        expect(getText(view)).toBe(`prefix\n${raw.replace("crow", "nest")}`);
    });

    test("selection at an embed boundary reveals source and refresh preserves selection", () => {
        let label = "missing";
        const raw = "intro\n![[crow]]\nafter\n";
        const view = editor(raw, { resolveEmbed: () => embed(label) });
        const from = raw.indexOf("![[crow]]");
        view.dispatch({ selection: { anchor: from } });
        expect(view.dom.querySelector(".test-embed")).toBeNull();
        view.dispatch({ selection: { anchor: 0 } });
        label = "linked";
        refreshImageSources(view);
        expect(view.dom.querySelector(".test-embed")?.textContent).toBe("linked");
        expect(view.state.selection.main.head).toBe(0);
        expect(getText(view)).toBe(raw);
    });

    test("@core multiple edits create and remove block candidates at line boundaries", () => {
        const view = editor("first\n\nplain\n\nlast\n", { resolveEmbed: embed });
        const original = getText(view);
        const plain = original.indexOf("plain");
        const last = original.indexOf("last");
        view.dispatch({ changes: [
            { from: plain, to: plain + 5, insert: "![[crow]]" },
            { from: last, to: last + 4, insert: "![[nest]]" },
        ] });
        expect(Array.from(view.dom.querySelectorAll(".test-embed"), item => item.textContent)).toEqual(["crow", "nest"]);
        const text = getText(view);
        view.dispatch({ changes: [
            { from: text.indexOf("![[crow]]"), insert: "prefix " },
            { from: text.indexOf("![[nest]]"), insert: "prefix " },
        ] });
        expect(view.dom.querySelectorAll(".cm-note-block-widget .test-embed")).toHaveLength(0);
        expect(view.dom.querySelectorAll(".test-embed")).toHaveLength(2);
    });

    test("@core table and embed candidates respond to a fence spanning unchanged lines", () => {
        const raw = "intro\n\n| Name | Count |\n| --- | --- |\n| crow | 2 |\n\n![[nest]]\n\nafter\n";
        const view = editor(raw, { resolveEmbed: embed });
        expect(view.dom.querySelector(".cm-note-table-grid")).not.toBeNull();
        expect(view.dom.querySelector(".test-embed")).not.toBeNull();
        view.dispatch({ changes: { from: 6, insert: "~~~\n" } });
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
        expect(view.dom.querySelector(".test-embed")).toBeNull();
        view.dispatch({ changes: { from: 6, to: 10 } });
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        expect(view.dom.querySelector(".cm-note-table-grid")).not.toBeNull();
        expect(view.dom.querySelector(".test-embed")).not.toBeNull();
        expect(getText(view)).toBe(raw);
    });

    test("table source callbacks are reevaluated after unrelated selection changes", () => {
        let source = false;
        const view = editor("intro\n\n| Name | Count |\n| --- | --- |\n| crow | 2 |\n", { keepSource: () => source });
        expect(view.dom.querySelector(".cm-note-table-grid")).not.toBeNull();
        source = true;
        view.dispatch({ selection: { anchor: 1 } });
        expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
        source = false;
        view.dispatch({ selection: { anchor: 2 } });
        expect(view.dom.querySelector(".cm-note-table-grid")).not.toBeNull();
    });

    test("reference images follow changed and multiline definitions", () => {
        const sources: string[] = [];
        const raw = "intro\n![crow][harbor name]\n\n[harbor\nname]: /one.png\n";
        const view = editor(raw, { imageResolver: source => {
            sources.push(source);
            const image = document.createElement("img");
            image.src = source;
            return image;
        } });
        expect(sources).toContain("/one.png");
        const position = getText(view).indexOf("one.png");
        view.dispatch({ changes: { from: position, to: position + "one.png".length, insert: "two.png" } });
        expect(sources).toContain("/two.png");
    });

    test("embed callbacks are reevaluated after unrelated selection changes", () => {
        let label = "before";
        const view = editor("intro\n\n![[crow]]\n", { resolveEmbed: () => embed(label) });
        expect(view.dom.querySelector(".test-embed")?.textContent).toBe("before");
        label = "after";
        view.dispatch({ selection: { anchor: 1 } });
        expect(view.dom.querySelector(".test-embed")?.textContent).toBe("after");
    });

    test("moved fence widget cannot replace source in read-only mode", () => {
        const raw = "intro\n```chart\nold\n```\n";
        const view = editor(raw, {
            readOnly: true,
            widgets: { chart: context => {
                const button = document.createElement("button");
                button.className = "test-chart";
                button.onclick = () => context.replace("changed");
                return button;
            } },
        });
        view.dispatch({ changes: { from: 0, insert: "prefix\n" } });
        view.dom.querySelector<HTMLButtonElement>(".test-chart")!.click();
        expect(getText(view)).toBe(`prefix\n${raw}`);
    });
});

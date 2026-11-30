import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { undo } from "@codemirror/commands";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { imageEmbed, imageResolver } from "../../../extensions/notes/browser/image-view.ts";
import { getText, mountEditor, type EditorOptions } from "../src";
import { installDOM } from "./dom";

let restore: () => void;
let views: EditorView[];

beforeEach(() => { restore = installDOM(); views = []; });
afterEach(() => { for (const view of views) view.destroy(); restore(); });

function editor(text: string, options: Omit<EditorOptions, "text"> = {}): EditorView {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = mountEditor(parent, { ...options, text });
    views.push(view);
    return view;
}

function image(view: EditorView): HTMLImageElement {
    const result = view.dom.querySelector<HTMLImageElement>(".cm-note-image");
    expect(result).not.toBeNull();
    return result!;
}

function handle(view: EditorView): HTMLElement {
    const result = Array.from(view.dom.querySelectorAll<HTMLElement>("button, [role=slider]"))
        .find(element => /resiz/i.test(element.getAttribute("aria-label") ?? ""));
    expect(result).toBeDefined();
    return result!;
}

function pointer(target: EventTarget, type: string, x: number): void {
    target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 }));
}

function geometry(element: HTMLElement, width: number): void {
    element.getBoundingClientRect = () => new window.DOMRect(0, 0, width, 100);
}

describe("image sizes in live preview", () => {
    test("@core renders width and dimensions without changing the destination or source", () => {
        for (const [suffix, width, height] of [["300", "300px", ""], ["300x200", "300px", "200px"]]) {
            const raw = `intro\n![crow|${suffix}](maps/crow.png)\n`;
            const calls: string[][] = [];
            const view = editor(raw, { imageResolver: (src, alt) => {
                calls.push([src, alt]);
                const result = document.createElement("img");
                result.src = src;
                result.alt = alt;
                return result;
            } });
            expect(calls).toContainEqual(["maps/crow.png", "crow"]);
            expect(image(view).style.width).toBe(width!);
            expect(image(view).style.height).toBe(height!);
            expect(getText(view)).toBe(raw);
        }
    });

    test("keeps invalid suffixes in alt text", () => {
        for (const suffix of ["0", "300x0", "0000", "12345", "12x12345", "wide", "-5", "12x"]) {
            const view = editor(`intro\n![crow|${suffix}](crow.png)`);
            expect(image(view).alt).toBe(`crow|${suffix}`);
            expect(image(view).style.width).toBe("");
        }
    });

    test("resolves sized wiki images using the same image path", () => {
        for (const suffix of ["300", "300x200"]) {
            const targets: string[] = [];
            const view = editor(`intro\n![[maps/crow.png|${suffix}]]\n`, { resolveEmbed: () => null, resolveImageEmbed: target => {
                targets.push(target);
                const result = document.createElement("img");
                result.alt = "crow";
                return { element: result, image: result };
            } });
            expect(targets).toContain("maps/crow.png");
            expect(image(view).style.width).toBe("300px");
            expect(image(view).style.height).toBe(suffix.includes("x") ? "200px" : "");
        }
    });

    test("inline and block wiki images use the image resolver and generic embeds keep their target", () => {
        for (const text of ["![[maps/crow.png|250]]", "before ![[maps/crow.png|250]] after"]) {
            const targets: string[] = [];
            const view = editor(`intro\n${text}\n`, { resolveImageEmbed: target => {
                targets.push(target);
                const img = document.createElement("img");
                return { element: img, image: img };
            } });
            expect(targets).toContain("maps/crow.png");
            expect(image(view).style.width).toBe("250px");
        }
        const generic: string[] = [];
        const view = editor("intro\n![[a note|250]]\n", {
            resolveImageEmbed: () => null,
            resolveEmbed: target => { generic.push(target); return document.createElement("span"); },
        });
        expect(generic).toContain("a note|250");
        expect(view.dom.querySelector(".cm-note-image-resize")).toBeNull();
    });

    test("@core the Notes page image resolver preserves the path when resizing", () => {
        const resolve = imageResolver(new NotesApi("http://notes.test/api/"), "source", () => 0);
        const view = editor("intro\n![[./crow.svg|300]]\nend", {
            imageResolver: resolve,
            resolveImageEmbed: imageEmbed(resolve),
        });
        const img = image(view);
        expect(new URL(img.src).searchParams.get("path")).toBe("./crow.svg");
        expect(img.alt).toBe("./crow.svg");
        geometry(img, 300);
        pointer(handle(view), "pointerdown", 300);
        pointer(window, "pointermove", 350);
        pointer(window, "pointerup", 350);
        expect(getText(view)).toBe("intro\n![[./crow.svg|350]]\nend");
        expect(new URL(image(view).src).searchParams.get("path")).toBe("./crow.svg");
    });

    test("a standalone wiki image keeps its edit-source control", () => {
        const source = "intro\n![[maps/crow.png|250]]\nend";
        const view = editor(source, { resolveImageEmbed: () => {
            const img = document.createElement("img");
            return { element: img, image: img };
        } });
        const edit = view.dom.querySelector<HTMLButtonElement>(".cm-note-block-widget .cm-note-edit-source");
        expect(edit).not.toBeNull();
        edit!.click();
        expect(view.state.selection.main.head).toBe(source.indexOf("![["));
        expect(view.dom.textContent).toContain("![[maps/crow.png|250]]");
        expect(getText(view)).toBe(source);
    });

    test("wiki image drag edits only the size in block and inline forms", () => {
        for (const text of ["![[maps/crow.png|300x200]]", "before ![[maps/crow.png|300x200]] after"]) {
            const view = editor(`intro\n${text}\n`, { resolveImageEmbed: () => {
                const img = document.createElement("img");
                return { element: img, image: img };
            } });
            geometry(image(view), 300);
            pointer(handle(view), "pointerdown", 300);
            pointer(window, "pointermove", 340);
            pointer(window, "pointerup", 340);
            expect(getText(view)).toBe(`intro\n${text.replace("|300x200", "|340")}\n`);
            expect(undo(view)).toBe(true);
            expect(getText(view)).toBe(`intro\n${text}\n`);
        }
    });

    test("@core read-only toggling cancels a drag and removes the handle", () => {
        const editability = new Compartment();
        const view = editor("intro\n![crow|300](crow.png)\n", { extensions: [Prec.high(editability.of([]))] });
        const raw = getText(view);
        geometry(image(view), 300);
        pointer(handle(view), "pointerdown", 300);
        pointer(window, "pointermove", 350);
        view.dispatch({ effects: editability.reconfigure(EditorState.readOnly.of(true)) });
        pointer(window, "pointerup", 350);
        expect(getText(view)).toBe(raw);
        expect(view.dom.querySelector(".cm-note-image-resize")).toBeNull();
        view.dispatch({ effects: editability.reconfigure([]) });
        expect(handle(view)).toBeDefined();
    });

    test("read-only shows size without a handle and source mode shows raw text", () => {
        const raw = "intro\n![crow|300x200](crow.png)\n";
        const locked = editor(raw, { readOnly: true });
        expect(image(locked).style.width).toBe("300px");
        expect(locked.dom.querySelector('[aria-label*="esiz"], [role=slider]')).toBeNull();
        const source = editor(raw, { source: true });
        expect(source.dom.querySelector("img")).toBeNull();
        expect(getText(source)).toBe(raw);
    });

    test("@core drag previews width, commits only its size, and undoes in one step", () => {
        const raw = "intro\n![crow|300x200](crow.png) after\n";
        const view = editor(raw);
        const img = image(view);
        geometry(img, 300);
        const grip = handle(view);
        pointer(grip, "pointerdown", 300);
        pointer(window, "pointermove", 350);
        expect(getText(view)).toBe(raw);
        expect(img.style.width).toBe("350px");
        pointer(window, "pointerup", 350);
        expect(getText(view)).toBe(raw.replace("|300x200", "|350"));
        expect(undo(view)).toBe(true);
        expect(getText(view)).toBe(raw);
    });

    test("keyboard resizing has a minimum and double-click removes the size", () => {
        const view = editor("intro\n![crow|30](crow.png)\n");
        handle(view).dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
        expect(getText(view)).toContain("![crow|24](crow.png)");
        handle(view).dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
        expect(getText(view)).toContain("![crow|34](crow.png)");
        handle(view).dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
        expect(getText(view)).toContain("![crow](crow.png)");
    });

    test("ordinary clicks keep the handle mounted for double-click reset", () => {
        const view = editor("intro\n![crow|300](crow.png)\n");
        const grip = handle(view);
        for (let i = 0; i < 2; i++) {
            pointer(grip, "pointerdown", 300);
            pointer(window, "pointerup", 300);
        }
        expect(handle(view)).toBe(grip);
        grip.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
        expect(getText(view)).toContain("![crow](crow.png)");
    });

    test("wrapper images resize, retain keyboard focus and never exceed four digits", () => {
        const view = editor("intro\n![crow|9999](crow.png)\n", { imageResolver: (_src, alt) => {
            const wrapper = document.createElement("span");
            const img = document.createElement("img");
            img.alt = alt;
            wrapper.append(img);
            return wrapper;
        } });
        handle(view).focus();
        handle(view).dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
        expect(getText(view)).toContain("|9999]");
        expect(document.activeElement).toBe(handle(view));
        handle(view).dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
        expect(getText(view)).toContain("|9989]");
        expect(document.activeElement).toBe(handle(view));
    });

    test("a changed image source makes a pending drop a no-op", () => {
        const view = editor("intro\n![crow|300](crow.png)\n");
        geometry(image(view), 300);
        pointer(handle(view), "pointerdown", 300);
        pointer(window, "pointermove", 350);
        const position = view.state.doc.toString().indexOf("crow.png");
        view.dispatch({ changes: { from: position, to: position + 8, insert: "nest.png" } });
        const changed = getText(view);
        pointer(window, "pointerup", 350);
        expect(getText(view)).toBe(changed);
    });

    test("@core a drag cannot resize an identical image that replaces the original", () => {
        const source = "![crow|300](crow.png)";
        const view = editor(`intro\n${source}${source}\n`);
        geometry(image(view), 300);
        pointer(handle(view), "pointerdown", 300);
        pointer(window, "pointermove", 350);
        const position = view.state.doc.toString().indexOf(source);
        view.dispatch({ changes: { from: position, to: position + source.length } });
        pointer(window, "pointerup", 350);
        expect(getText(view)).toBe(`intro\n${source}\n`);
    });

    test("@core opening and editing a word preserves all other file bytes", () => {
        const root = mkdtempSync(join(tmpdir(), "notes-size-bytes-"));
        try {
            const raw = "\uFEFF# Crow  \r\n\r\n![map|300x200](maps/crow.png)\r\n![[maps/crow.png|400]]\r\ntarget\t\r\n";
            const path = join(root, "crow.md");
            writeFileSync(path, raw);
            const view = editor(readFileSync(path, "utf8"));
            const at = view.state.doc.toString().indexOf("target");
            view.dispatch({ changes: { from: at, to: at + 6, insert: "nest" } });
            writeFileSync(path, getText(view));
            expect(readFileSync(path)).toEqual(Buffer.from(raw.replace("target", "nest")));
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});

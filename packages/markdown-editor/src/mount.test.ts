import { Prec } from "@codemirror/state";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { EditorView } from "@codemirror/view";

const window = new Window({ url: "https://example.test/" });
const previous = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window), getSelection: window.getSelection.bind(window),
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
});

afterAll(async () => {
    for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    await window.happyDOM.close();
});

test("mountMarkdownEditor reads, replaces, locks and releases the document", async () => {
    const { mountMarkdownEditor } = await import("./mount");
    const parent = window.document.createElement("div") as unknown as HTMLElement;
    window.document.body.append(parent as never);
    const changes: string[] = [];
    const modes: boolean[] = [];
    const editor = mountMarkdownEditor(parent, {
        value: "# Title",
        onChange: (markdown) => changes.push(markdown),
        onSourceModeChange: (sourceMode) => modes.push(sourceMode),
        className: "note-body",
    });

    expect(editor.getValue()).toBe("# Title");
    expect(parent.classList.contains("md-editor")).toBe(true);
    expect(parent.classList.contains("note-body")).toBe(true);

    editor.view.dispatch({ changes: { from: 7, insert: "!" } });
    expect(changes).toEqual(["# Title!"]);

    editor.setValue("replaced");
    expect(editor.getValue()).toBe("replaced");
    expect(changes).toEqual(["# Title!"]);

    editor.setReadOnly(true);
    expect(editor.view.state.readOnly).toBe(true);
    editor.setReadOnly(false);
    expect(editor.view.state.readOnly).toBe(false);

    editor.setSourceMode(true);
    expect(editor.getSourceMode()).toBe(true);
    expect(modes).toEqual([]);

    editor.setExtensions([EditorView.editorAttributes.of({ "data-host": "yes" })]);
    expect(editor.view.dom.getAttribute("data-host")).toBe("yes");
    editor.setExtensions([]);
    expect(editor.view.dom.getAttribute("data-host")).toBeNull();

    editor.destroy();
    expect(parent.querySelector(".cm-editor")).toBeNull();
    expect(parent.classList.contains("md-editor")).toBe(false);
});

test("a click on a rendered wiki link follows it unless the cursor is inside it", async () => {
    const { mountMarkdownEditor } = await import("./mount");
    const parent = window.document.createElement("div") as unknown as HTMLElement;
    window.document.body.append(parent as never);
    const followed: { target: string; newTab: boolean }[] = [];
    const text = "Go to [[Crow]] now\n";
    const editor = mountMarkdownEditor(parent, {
        value: text,
        onFollowLink: (target, options) => followed.push({ target, newTab: options.newTab }),
        // A host selection handler that claims every press must not starve link following.
        extensions: [Prec.highest(EditorView.domEventHandlers({ mousedown: () => true }))],
    });
    const view = editor.view;
    const press = (selector: string, init: Record<string, unknown> = {}) => {
        const target = view.contentDOM.querySelector(selector)!;
        for (const type of ["mousedown", "mouseup"]) {
            target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }) as never);
        }
    };

    expect(view.contentDOM.textContent).toContain("Go to Crow now");
    press(".cm-md-wiki");
    expect(followed).toEqual([{ target: "Crow", newTab: false }]);

    press(".cm-md-wiki", { metaKey: true });
    expect(followed.at(-1)).toEqual({ target: "Crow", newTab: true });

    press(".cm-line");
    expect(followed).toHaveLength(2);

    view.dispatch({ selection: { anchor: text.indexOf("Crow") + 1 } });
    expect(view.contentDOM.textContent).toContain("Go to [[Crow]] now");
    press(".cm-md-wiki");
    expect(followed).toHaveLength(2);
    editor.destroy();
});

test("links to notes that do not exist are marked missing", async () => {
    const { mountMarkdownEditor } = await import("./mount");
    const { wikiExists } = await import("./wiki-links");
    const parent = window.document.createElement("div") as unknown as HTMLElement;
    window.document.body.append(parent as never);
    const asked: string[] = [];
    const editor = mountMarkdownEditor(parent, {
        value: "See [[Crow]] and [[Ghost]] and [[#Heading]]\n",
        extensions: [wikiExists.of(async (target) => { asked.push(target); return target !== "Ghost"; })],
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const missing = Array.from(editor.view.contentDOM.querySelectorAll(".cm-md-wiki-missing")).map((node) => node.textContent);
    expect(missing).toEqual(["Ghost"]);
    expect(asked.sort()).toEqual(["Crow", "Ghost"]);
    editor.destroy();
});

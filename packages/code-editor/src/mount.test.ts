import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { EditorView } from "@codemirror/view";
import { foldable, language } from "@codemirror/language";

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

function host(): HTMLElement {
    const parent = window.document.createElement("div") as unknown as HTMLElement;
    window.document.body.append(parent as never);
    return parent;
}

function viewOf(parent: HTMLElement): EditorView {
    const dom = parent.querySelector(".cm-editor") as unknown as HTMLElement;
    const view = EditorView.findFromDOM(dom);
    if (!view) throw new Error("no editor view under parent");
    return view;
}

// The line's own range is foldable only once its language has loaded.
function foldableAt(view: EditorView, pos: number): boolean {
    const line = view.state.doc.lineAt(pos);
    return foldable(view.state, line.from, line.to) !== null && view.state.facet(language) !== null;
}

async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > timeoutMs) throw new Error("condition not met in time");
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

test("mountCodeEditor reads text and reports user edits through onChange", async () => {
    const { mountCodeEditor } = await import("./mount");
    const parent = host();
    const changes: string[] = [];
    const editor = mountCodeEditor(parent, {
        path: "notes.txt",
        text: "one",
        wordWrap: false,
        tabSize: 4,
        onChange: (text) => changes.push(text),
    });

    expect(parent.classList.contains("code-editor")).toBe(true);
    viewOf(parent).dispatch({ changes: { from: 3, insert: "!" } });
    expect(changes).toEqual(["one!"]);

    editor.setText("replaced");
    expect(viewOf(parent).state.doc.toString()).toBe("replaced");
    expect(changes).toEqual(["one!"]);

    editor.destroy();
});

test("a JSON object folds and highlights through the language picked from its name", async () => {
    const { foldCode } = await import("@codemirror/language");
    const { mountCodeEditor } = await import("./mount");
    const parent = host();
    const editor = mountCodeEditor(parent, {
        path: "config/settings.json",
        text: "{\n    \"a\": 1,\n    \"b\": [\n        2\n    ]\n}",
        wordWrap: false,
        tabSize: 4,
    });

    await until(() => foldableAt(viewOf(parent), 0));
    const view = viewOf(parent);
    expect(foldCode(view)).toBe(true);
    expect(parent.querySelector(".cm-foldPlaceholder")).not.toBeNull();
    expect(view.state.facet(language)?.name).toBe("json");

    editor.destroy();
});

test("a TypeScript file folds a function body while a plain text file does not", async () => {
    const { mountCodeEditor } = await import("./mount");
    const text = "function run() {\n    return 1;\n}";

    const ts = host();
    const tsEditor = mountCodeEditor(ts, { path: "src/run.ts", text, wordWrap: false, tabSize: 2 });
    await until(() => foldableAt(viewOf(ts), 0));
    tsEditor.destroy();

    const plain = host();
    const plainEditor = mountCodeEditor(plain, { path: "notes.txt", text, wordWrap: false, tabSize: 2 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(foldableAt(viewOf(plain), 0)).toBe(false);
    plainEditor.destroy();
});

test("destroy removes the editor DOM and the host class", async () => {
    const { mountCodeEditor } = await import("./mount");
    const parent = host();
    const editor = mountCodeEditor(parent, { path: "a.json", text: "{}", wordWrap: true, tabSize: 2 });
    expect(parent.querySelector(".cm-editor")).not.toBeNull();

    editor.destroy();
    expect(parent.querySelector(".cm-editor")).toBeNull();
    expect(parent.classList.contains("code-editor")).toBe(false);
});

test("a language load that resolves after destroy is ignored", async () => {
    const { mountCodeEditor } = await import("./mount");
    const parent = host();
    const editor = mountCodeEditor(parent, { path: "data.json", text: "{}", wordWrap: false, tabSize: 2 });
    editor.destroy();

    // The load settles after destroy; the guard must keep it from touching the removed view.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(parent.querySelector(".cm-editor")).toBeNull();
});

test("an echo of the last onChange text keeps the cursor and undo history", async () => {
    const { mountCodeEditor } = await import("./mount");
    const { undo } = await import("@codemirror/commands");
    const parent = host();
    const editor = mountCodeEditor(parent, { path: "notes.txt", text: "one", wordWrap: false, tabSize: 4 });
    const view = viewOf(parent);

    view.dispatch({ changes: { from: 3, insert: "!" }, selection: { anchor: 2 } });
    editor.setText("one!");

    expect(view.state.selection.main.head).toBe(2);
    undo(view);
    expect(view.state.doc.toString()).toBe("one");

    editor.destroy();
});

test("an external replacement shows the new text, keeps the cursor offset and leaves nothing to undo", async () => {
    const { mountCodeEditor } = await import("./mount");
    const { undo } = await import("@codemirror/commands");
    const parent = host();
    const editor = mountCodeEditor(parent, { path: "notes.txt", text: "alpha", wordWrap: false, tabSize: 4 });
    const view = viewOf(parent);
    view.dispatch({ selection: { anchor: 3 } });

    editor.setText("beta gamma");
    expect(view.state.doc.toString()).toBe("beta gamma");
    expect(view.state.selection.main.head).toBe(3);

    undo(view);
    expect(view.state.doc.toString()).toBe("beta gamma");

    editor.destroy();
});

test("scrollToLine clamps to the document and openFind shows the search panel", async () => {
    const { mountCodeEditor } = await import("./mount");
    const parent = host();
    const editor = mountCodeEditor(parent, { path: "lines.txt", text: "a\nb\nc", wordWrap: false, tabSize: 4 });
    const view = viewOf(parent);

    editor.scrollToLine(99);
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
    editor.scrollToLine(0);
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(1);

    editor.openFind();
    expect(parent.querySelector(".cm-search")).not.toBeNull();

    editor.destroy();
});

test("mounting again adds no style rules to the document", async () => {
    const { mountCodeEditor } = await import("./mount");
    const cssLength = () => Array.from(window.document.querySelectorAll("style"), (style) => style.textContent ?? "").join("").length
        + (window.document.adoptedStyleSheets ?? []).reduce((total, sheet) => total + sheet.cssRules.length, 0);
    const mountOnce = () => {
        const parent = host();
        mountCodeEditor(parent, { path: "a.txt", text: "a", wordWrap: false, tabSize: 2 }).destroy();
        parent.remove();
    };

    mountOnce();
    const after = cssLength();
    mountOnce();
    expect(after).toBeGreaterThan(0);
    expect(cssLength()).toBe(after);
});

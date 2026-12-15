import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { createRoot, type Root } from "react-dom/client";
import { act, createRef } from "react";
import { EditorView } from "@codemirror/view";

const window = new Window({ url: "https://example.test/" });
const previous = new Map<string, PropertyDescriptor | undefined>();
const reactGlobals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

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
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(async () => {
    delete reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    await window.happyDOM.close();
});

function mountInto(): { container: HTMLElement; root: Root } {
    const container = window.document.createElement("div") as unknown as HTMLElement;
    window.document.body.append(container as never);
    const root = createRoot(container);
    return { container, root };
}

function viewOf(container: HTMLElement): EditorView {
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as unknown as HTMLElement);
    if (!view) throw new Error("no editor view under container");
    return view;
}

test("an echo of the last onChange text leaves the cursor and undo history alone", async () => {
    const { CodeEditor } = await import("./CodeEditor");
    const { undo } = await import("@codemirror/commands");
    const { container, root } = mountInto();
    const changes: string[] = [];
    const ref = createRef<import("./CodeEditor").CodeEditorRef>();
    const render = (text: string) => (
        <CodeEditor
            ref={ref}
            path="notes.txt"
            text={text}
            wordWrap={false}
            tabSize={4}
            onChange={(next) => changes.push(next)}
        />
    );

    await act(async () => root.render(render("one")));
    const view = viewOf(container);
    view.dispatch({ changes: { from: 3, insert: "!" }, selection: { anchor: 1 } });
    expect(changes).toEqual(["one!"]);

    await act(async () => root.render(render("one!")));
    expect(view.state.selection.main.head).toBe(1);
    expect(changes).toEqual(["one!"]);
    undo(view);
    expect(view.state.doc.toString()).toBe("one");
    expect(changes).toEqual(["one!", "one"]);

    await act(async () => root.render(render("fresh text")));
    expect(view.state.doc.toString()).toBe("fresh text");
    expect(changes).toEqual(["one!", "one"]);

    await act(async () => root.unmount());
});

test("the ref opens find and scrolls to a line", async () => {
    const { CodeEditor } = await import("./CodeEditor");
    const ref = createRef<import("./CodeEditor").CodeEditorRef>();
    const { container, root } = mountInto();
    await act(async () => root.render(
        <CodeEditor ref={ref} path="lines.txt" text={"a\nb\nc"} wordWrap={false} tabSize={2} />,
    ));

    await act(async () => ref.current?.scrollToLine(2));
    expect(viewOf(container).state.doc.lineAt(viewOf(container).state.selection.main.head).number).toBe(2);
    await act(async () => ref.current?.openFind());
    expect(container.querySelector(".cm-search")).not.toBeNull();

    await act(async () => root.unmount());
});

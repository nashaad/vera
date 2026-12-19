import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { imagePreview } from "./images";
import { refreshPreview } from "./keep-source";
import { notesFlavor } from "./flavor";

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

function mount(doc: string, cursor: number, resolve?: (ref: string) => string) {
    const parent = window.document.createElement("div") as unknown as HTMLElement;
    (window.document.body as unknown as HTMLElement).append(parent);
    const extensions: Extension[] = [
        markdown({ base: markdownLanguage, extensions: notesFlavor }),
        imagePreview({ store: async () => null, resolve }),
    ];
    return new EditorView({
        parent,
        state: EditorState.create({ doc, selection: { anchor: cursor }, extensions }),
    });
}

function previewSources(view: EditorView): string[] {
    const images = view.contentDOM.querySelectorAll(".cm-md-image img");
    return Array.from(images).map(img => img.getAttribute("src") ?? "");
}

async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
}

test("a reference inside inline code draws no picture", async () => {
    const view = mount("intro\nsee `![](pasted-x.webp)` here", 0);
    await settle();
    expect(previewSources(view)).toEqual([]);
    view.destroy();
});

test("a reference inside a fenced code block draws no picture", async () => {
    const view = mount("```\n![](pasted-x.webp)\n```\nafter", 0);
    await settle();
    expect(previewSources(view)).toEqual([]);
    view.destroy();
});

test("a normal reference draws one picture", async () => {
    const view = mount("intro\n![](real.webp)\nafter", 0);
    await settle();
    expect(previewSources(view)).toEqual(["real.webp"]);
    view.destroy();
});

test("a line with a code-span reference followed by a real image draws only the real one", async () => {
    const view = mount("`![](literal.webp)` and ![](real.webp)\nafter", 0);
    await settle();
    expect(previewSources(view)).toEqual(["real.webp"]);
    view.destroy();
});

test("every image on a line draws its own picture, in order", async () => {
    const view = mount("intro\nStart![](one.webp)![alt|small](two.webp) end\nafter", 0);
    await settle();
    expect(previewSources(view)).toEqual(["one.webp", "two.webp"]);
    expect(view.contentDOM.textContent).not.toContain("one.webp");
    expect(view.contentDOM.textContent).not.toContain("two.webp");
    view.destroy();
});

function firstImage(view: EditorView): HTMLImageElement {
    return view.contentDOM.querySelector(".cm-md-image img") as HTMLImageElement;
}

function mountVersioned(doc: string) {
    const state = { version: 0 };
    const view = mount(doc, 0, ref => `${ref}?version=${state.version}`);
    return { view, state };
}

test("a new address for the same reference keeps the picture element", async () => {
    const { view, state } = mountVersioned("intro\n![](real.webp)\nafter");
    await settle();
    const before = firstImage(view);
    state.version = 1;
    view.dispatch({ effects: refreshPreview.of(null) });
    await settle();
    expect(firstImage(view)).toBe(before);
    expect(before.getAttribute("src")).toBe("real.webp?version=1");
    view.destroy();
});

test("text typed above a picture keeps its element", async () => {
    const { view } = mountVersioned("intro\n![](real.webp)\nafter");
    await settle();
    const before = firstImage(view);
    view.dispatch({ changes: { from: 0, insert: "more " } });
    await settle();
    expect(firstImage(view)).toBe(before);
    view.destroy();
});

test("a size button pressed after typing above rewrites the right alt text", async () => {
    const { view } = mountVersioned("intro\n![a](real.webp)\nafter");
    await settle();
    view.dispatch({ changes: { from: 0, insert: "more " } });
    await settle();
    const buttons = Array.from(view.contentDOM.querySelectorAll(".cm-md-image-bar button"));
    const full = buttons.find(button => button.textContent === "full") as HTMLElement;
    full.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }) as unknown as Event);
    expect(view.state.doc.toString()).toBe("more intro\n![a|full](real.webp)\nafter");
    view.destroy();
});

test("a different reference gets a different picture element", async () => {
    const view = mount("intro\n![](one.webp)\nafter", 0);
    await settle();
    const before = firstImage(view);
    view.dispatch({ changes: { from: 10, to: 18, insert: "two.webp" } });
    await settle();
    expect(firstImage(view)).not.toBe(before);
    expect(previewSources(view)).toEqual(["two.webp"]);
    view.destroy();
});

test("a loaded picture asks the editor to measure again", async () => {
    const view = mount("intro\n![](real.webp)\nafter", 0);
    await settle();
    let measures = 0;
    view.requestMeasure = () => { measures += 1; };
    firstImage(view).dispatchEvent(new window.Event("load") as unknown as Event);
    expect(measures).toBe(1);
    view.destroy();
});

test("a picture that loads after an error loses the broken mark", async () => {
    const view = mount("intro\n![](real.webp)\nafter", 0);
    await settle();
    const img = firstImage(view);
    const wrap = img.closest(".cm-md-image") as HTMLElement;
    img.dispatchEvent(new window.Event("error") as unknown as Event);
    expect(wrap.classList.contains("cm-md-image-broken")).toBe(true);
    img.dispatchEvent(new window.Event("load") as unknown as Event);
    expect(wrap.classList.contains("cm-md-image-broken")).toBe(false);
    view.destroy();
});

test("the broken mark stays through an update that keeps the address", async () => {
    const { view } = mountVersioned("intro\n![](real.webp)\nafter");
    await settle();
    const img = firstImage(view);
    img.dispatchEvent(new window.Event("error") as unknown as Event);
    view.dispatch({ changes: { from: 0, insert: "more " } });
    await settle();
    expect((firstImage(view).closest(".cm-md-image") as HTMLElement).classList.contains("cm-md-image-broken")).toBe(true);
    view.destroy();
});

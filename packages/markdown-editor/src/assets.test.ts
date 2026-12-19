import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { assetDropHandler, type DroppedFile } from "./assets";
import { prepareImage, ImageRefusal } from "./image-prepare";
import { notesFlavor } from "./flavor";

const window = new Window({ url: "https://example.test/" });
const previous = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window), getSelection: window.getSelection.bind(window),
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window), FileReader: window.FileReader,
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

function mount(
    doc: string,
    cursor: number,
    store: (file: DroppedFile) => Promise<string | null>,
    extra: Extension[] = [],
) {
    const parent = window.document.createElement("div") as unknown as HTMLElement;
    (window.document.body as unknown as HTMLElement).append(parent);
    const view = new EditorView({
        parent,
        state: EditorState.create({
            doc,
            selection: { anchor: cursor },
            extensions: [assetDropHandler({ store }), ...extra],
        }),
    });
    return view;
}

function markdownExtras(): Extension[] {
    return [markdown({ base: markdownLanguage, extensions: notesFlavor })];
}

function pasteFiles(view: EditorView, files: File[]): void {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files } });
    view.contentDOM.dispatchEvent(event as unknown as Event);
}

function dropFiles(view: EditorView, files: File[]): void {
    const event = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"] } });
    Object.defineProperty(event, "clientX", { value: 0 });
    Object.defineProperty(event, "clientY", { value: 0 });
    view.contentDOM.dispatchEvent(event as unknown as Event);
}

async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
}

test("a pasted file is stored and its markdown is inserted at the cursor", async () => {
    const seen: DroppedFile[] = [];
    const view = mount("ab", 1, async (file) => {
        seen.push(file);
        return "![](pasted-20261214-101010.webp)";
    });
    const file = new window.File(["image-bytes"], "shot.png", { type: "image/png" }) as unknown as File;
    pasteFiles(view, [file]);
    await settle();
    expect(seen.map(item => [item.name, item.type])).toEqual([["shot.png", "image/png"]]);
    expect(new TextDecoder().decode(seen[0]!.bytes)).toBe("image-bytes");
    expect(view.state.doc.toString()).toBe("a![](pasted-20261214-101010.webp)b");
    view.destroy();
});

test("a declined file leaves the document unchanged and each accepted file is inserted", async () => {
    let calls = 0;
    const view = mount("", 0, async () => (++calls === 1 ? null : "![](second.webp)"));
    const first = new window.File(["a"], "a.gif", { type: "image/gif" }) as unknown as File;
    const second = new window.File(["b"], "b.jpg", { type: "image/jpeg" }) as unknown as File;
    pasteFiles(view, [first, second]);
    await settle();
    expect(calls).toBe(2);
    expect(view.state.doc.toString()).toBe("![](second.webp)");
    view.destroy();
});

test("prepareImage refuses SVG, unknown types, empty files and oversize files", async () => {
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: "image/svg+xml" });
    await expect(prepareImage(svg)).rejects.toThrow("SVG images cannot be inserted");
    await expect(prepareImage(new Blob(["hello"]))).rejects.toThrow("Use a PNG, JPEG, GIF or WebP image.");
    await expect(prepareImage(new Blob([]))).rejects.toThrow(ImageRefusal);
    const big = new Blob([new Uint8Array(100 * 1024 * 1024 + 1)]);
    await expect(prepareImage(big)).rejects.toThrow("Images over 100 MB cannot be inserted.");
    const gif = new Blob([Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(500 * 1024)])]);
    await expect(prepareImage(gif)).rejects.toThrow("GIF images must be 500 KB or smaller.");
});

test("a pasted image with the cursor in inline code lands after the code span", async () => {
    const view = mount("see `code` end", 6, async () => "![](p.webp)", markdownExtras());
    pasteFiles(view, [new window.File(["x"], "x.png", { type: "image/png" }) as unknown as File]);
    await settle();
    expect(view.state.doc.toString()).toBe("see `code`![](p.webp) end");
    view.destroy();
});

test("a pasted image with the cursor in a closed fence lands below the fence", async () => {
    const view = mount("```\nlet x\n```\nafter", 6, async () => "![](p.webp)", markdownExtras());
    pasteFiles(view, [new window.File(["x"], "x.png", { type: "image/png" }) as unknown as File]);
    await settle();
    expect(view.state.doc.toString()).toBe("```\nlet x\n```\n\n![](p.webp)\nafter");
    view.destroy();
});

test("a selection inside inline code is kept and the image goes after the span", async () => {
    const view = mount("a `code` b", 0, async () => "![](p.webp)", markdownExtras());
    view.dispatch({ selection: { anchor: 3, head: 5 } });
    pasteFiles(view, [new window.File(["x"], "x.png", { type: "image/png" }) as unknown as File]);
    await settle();
    expect(view.state.doc.toString()).toBe("a `code`![](p.webp) b");
    view.destroy();
});

test("two files pasted inside inline code both land after the span, in order", async () => {
    let calls = 0;
    const view = mount("a `code` b", 4, async () => (++calls === 1 ? "![](one.webp)" : "![](two.webp)"), markdownExtras());
    const first = new window.File(["a"], "a.png", { type: "image/png" }) as unknown as File;
    const second = new window.File(["b"], "b.png", { type: "image/png" }) as unknown as File;
    pasteFiles(view, [first, second]);
    await settle();
    expect(view.state.doc.toString()).toBe("a `code`![](one.webp)![](two.webp) b");
    expect(view.state.selection.main.head).toBe("a `code`![](one.webp)![](two.webp)".length);
    view.destroy();
});

test("prepareImage keeps a small GIF byte for byte", async () => {
    const bytes = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(1024, 7)]);
    const prepared = await prepareImage(new Blob([bytes]));
    expect(prepared.mime).toBe("image/gif");
    expect(new Uint8Array(await prepared.blob.arrayBuffer())).toEqual(new Uint8Array(bytes));
});

test("a dropped file the host declines leaves the document unchanged", async () => {
    const offered: string[] = [];
    const view = mount("End", 0, async (file) => {
        offered.push(file.name);
        return null;
    });
    view.posAtCoords = () => 0;
    const text = new window.File(["hello"], "notes.txt", { type: "text/plain" }) as unknown as File;
    const svg = new window.File(["<svg></svg>"], "icon.svg", { type: "image/svg+xml" }) as unknown as File;
    dropFiles(view, [text, svg]);
    await settle();
    expect(offered).toEqual(["notes.txt", "icon.svg"]);
    expect(view.state.doc.toString()).toBe("End");
    view.destroy();
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { ArcDocument } from "../../clients/ui/src/pages/arc/ArcDocument.tsx";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import type { ArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { editorGlobals, editorView, setEditorText, waitForEditor } from "./editor-dom.ts";

const previous = new Map<string, PropertyDescriptor | undefined>();
let window: Window;
let container: HTMLElement;
let root: Root;
let stored = 0;

const arc = {
    status: async () => ({ state: "ready" }),
    putImage: async () => ({ name: `${String(++stored).padStart(64, "0")}.gif` }),
    getImage: async () => null,
} as unknown as ArcSource;

beforeEach(async () => {
    stored = 0;
    window = new Window({ url: "https://example.test" });
    const globals = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement,
        Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, FileReader: window.FileReader, IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container as unknown as HTMLElement);
});

afterEach(async () => {
    await act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    previous.clear();
    await window.happyDOM.close();
});

function Harness({ initial, editing = true, maxLength, disabled }: { initial: string; editing?: boolean; maxLength?: number; disabled?: boolean }) {
    const [value, setValue] = useState(initial);
    return <ArcSourcesProvider sources={{ arc }}>
        <ArcDocument label="Description" inputLabel="Task body" value={value} editing={editing} maxLength={maxLength} disabled={disabled} onChange={setValue} />
        <output data-testid="value">{value}</output>
    </ArcSourcesProvider>;
}

const shownValue = () => container.querySelector("output")!.textContent;
const alertText = () => container.querySelector('[role="alert"]')?.textContent;

function gif(name: string): File {
    return new File([new TextEncoder().encode("GIF89a" + name)], `${name}.gif`, { type: "image/gif" });
}

async function paste(view: Awaited<ReturnType<typeof waitForEditor>>, files: File[]) {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files, types: ["Files"], getData: () => "" } });
    await act(async () => { view.contentDOM.dispatchEvent(event as unknown as Event); });
    for (let wait = 0; wait < 50 && container.textContent?.includes("Adding image"); wait++) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    return event;
}

const reference = (n: number) => `![](arc-image:${String(n).padStart(64, "0")}.gif)`;

test("the editor carries the field's accessible name and edits flow to the owner", async () => {
    await act(async () => root.render(<Harness initial="Start" />));
    const view = await waitForEditor(container, "Task body");
    expect(view.contentDOM.getAttribute("role")).toBe("textbox");
    await setEditorText(view, "Changed");
    expect(shownValue()).toBe("Changed");
});

test("disabled makes the editor read only and disables the format buttons", async () => {
    await act(async () => root.render(<Harness initial="Start" disabled />));
    const view = await waitForEditor(container, "Task body");
    expect(view.state.readOnly).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Bold"]')!.disabled).toBe(true);
});

test("a pasted image is stored and its reference lands after the cursor", async () => {
    await act(async () => root.render(<Harness initial="Intro" />));
    const view = await waitForEditor(container, "Task body");
    view.dispatch({ selection: { anchor: 5 } });
    const event = await paste(view, [gif("a"), gif("b")]);
    expect(event.defaultPrevented).toBe(true);
    expect(shownValue()).toBe(`Intro\n${reference(1)}\n${reference(2)}\n`);
    const caret = view.state.selection.main.head;
    expect(caret).toBe(`Intro\n${reference(1)}\n${reference(2)}`.length);
});

test("a paste with no image files stores nothing", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    await paste(view, [new File(["x"], "notes.txt", { type: "text/plain" })]);
    expect(stored).toBe(0);
    expect(shownValue()).toBe("");
});

test("more than ten images keep the first ten and say so", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    await paste(view, Array.from({ length: 12 }, (_, n) => gif(String(n))));
    expect(shownValue()!.split("\n").filter((line) => line.startsWith("![](arc-image:"))).toHaveLength(10);
    expect(alertText()).toBe("Only the first 10 images were added.");
});

test("an insert that would pass the length limit is refused with a message", async () => {
    await act(async () => root.render(<Harness initial="Short" maxLength={20} />));
    const view = await waitForEditor(container, "Task body");
    await paste(view, [gif("a")]);
    expect(shownValue()).toBe("Short");
    expect(alertText()).toBe("The description is full.");
});

test("typing past the length limit is refused with a message and shrinking is allowed", async () => {
    await act(async () => root.render(<Harness initial="12345" maxLength={6} />));
    const view = await waitForEditor(container, "Task body");
    await act(async () => { view.dispatch({ changes: { from: 5, insert: "67" } }); });
    expect(shownValue()).toBe("12345");
    expect(alertText()).toBe("The description is full.");
    await act(async () => { view.dispatch({ changes: { from: 4, to: 5 } }); });
    expect(shownValue()).toBe("1234");
    expect(alertText()).toBeUndefined();
});

test("format buttons wrap the selection or prefix its lines", async () => {
    await act(async () => root.render(<Harness initial={"one two\nthree"} />));
    const view = await waitForEditor(container, "Task body");
    const press = async (name: string) => { await act(async () => { container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click(); }); };
    view.dispatch({ selection: { anchor: 0, head: 3 } });
    await press("Bold");
    expect(shownValue()).toBe("**one** two\nthree");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("one");
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    await press("Checklist");
    expect(shownValue()).toBe("- [ ] **one** two\n- [ ] three");
    view.dispatch({ selection: { anchor: 0 } });
    await press("Heading");
    expect(shownValue()).toBe("## - [ ] **one** two\n- [ ] three");
});

const modeButton = (name: string) => [...container.querySelectorAll<HTMLButtonElement>(".arc-md-mode button")].find((button) => button.textContent === name)!;
const pressedMode = () => container.querySelector<HTMLButtonElement>('.arc-md-mode button[aria-pressed="true"]')?.textContent;

test("the mode switch shows Formatted pressed and toggles the editor between preview and source", async () => {
    await act(async () => root.render(<Harness initial={`Top\n${reference(7)}\nEnd`} />));
    const view = await waitForEditor(container, "Task body");
    view.dispatch({ selection: { anchor: 0 } });
    expect(container.querySelector('[role="group"][aria-label="Editor mode"]')).not.toBeNull();
    expect(pressedMode()).toBe("Formatted");
    expect(container.querySelector(".cm-arc-image")).not.toBeNull();
    await act(async () => { modeButton("Markdown").click(); });
    expect(pressedMode()).toBe("Markdown");
    expect(container.querySelector(".cm-arc-image")).toBeNull();
    expect(view.contentDOM.textContent).toContain("arc-image:");
    await act(async () => { modeButton("Formatted").click(); });
    expect(pressedMode()).toBe("Formatted");
});

test("closing the editor and editing again opens on Formatted", async () => {
    await act(async () => root.render(<Harness initial="Text" />));
    await waitForEditor(container, "Task body");
    await act(async () => { modeButton("Markdown").click(); });
    expect(pressedMode()).toBe("Markdown");
    await act(async () => root.render(<Harness initial="Text" editing={false} />));
    await act(async () => root.render(<Harness initial="Text" />));
    await waitForEditor(container, "Task body");
    expect(pressedMode()).toBe("Formatted");
});

test("Mod-Alt-s moves the mode switch between Formatted and Markdown", async () => {
    await act(async () => root.render(<Harness initial="Plain" />));
    const view = await waitForEditor(container, "Task body");
    const toggle = async () => {
        // Mod is Cmd on macOS and Ctrl elsewhere, so the event carries the modifier the platform binds.
        const mod = process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true };
        const key = new window.KeyboardEvent("keydown", { key: "s", code: "KeyS", altKey: true, ...mod, bubbles: true, cancelable: true });
        await act(async () => { view.contentDOM.dispatchEvent(key as unknown as Event); });
    };
    await toggle();
    expect(pressedMode()).toBe("Markdown");
    await toggle();
    expect(pressedMode()).toBe("Formatted");
});

test("the chosen mode stays through Expand and Restore", async () => {
    await act(async () => root.render(<Harness initial={`Top\n${reference(7)}\nEnd`} />));
    await waitForEditor(container, "Task body");
    await act(async () => { modeButton("Markdown").click(); });
    const sizeButton = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await act(async () => { sizeButton("Expand to fill").click(); });
    let view = await waitForEditor(container, "Task body");
    expect(container.querySelector("dialog.arc-document-expanded")).not.toBeNull();
    expect(pressedMode()).toBe("Markdown");
    expect(container.querySelector(".cm-arc-image")).toBeNull();
    expect(view.contentDOM.textContent).toContain("arc-image:");
    await act(async () => { sizeButton("Restore editor size").click(); });
    view = await waitForEditor(container, "Task body");
    expect(container.querySelector("dialog.arc-document-expanded")).toBeNull();
    expect(pressedMode()).toBe("Markdown");
    expect(view.contentDOM.textContent).toContain("arc-image:");
});

test("the field has no Markdown footer under the editor", async () => {
    await act(async () => root.render(<Harness initial="Plain" />));
    await waitForEditor(container, "Task body");
    expect(container.querySelector(".arc-md-foot")).toBeNull();
    expect(container.querySelector(".arc-md-surface + div")).toBeNull();
});

test("a stored image reference is hidden behind its preview until the cursor is on the line", async () => {
    await act(async () => root.render(<Harness initial={`Top\n${reference(7)}\nEnd`} />));
    const view = await waitForEditor(container, "Task body");
    view.dispatch({ selection: { anchor: 0 } });
    expect(container.querySelector(".cm-arc-image")).not.toBeNull();
    expect(container.querySelector(".cm-arc-image canvas")).not.toBeNull();
});

test("the read view renders markdown and click starts editing", async () => {
    let edits = 0;
    await act(async () => root.render(<ArcSourcesProvider sources={{ arc }}>
        <ArcDocument label="Description" inputLabel="Task body" value={"## Plan\n\n- [ ] ship"} editing={false} onEdit={() => { edits++; }} onChange={() => {}} />
    </ArcSourcesProvider>));
    expect(container.querySelector(".arc-document-read h2")?.textContent).toBe("Plan");
    expect(editorView(container, "Task body")).toBeNull();
    await act(async () => { container.querySelector<HTMLElement>(".arc-document-read")!.click(); });
    expect(edits).toBe(1);
});

test("unmounting the editor destroys its view", async () => {
    await act(async () => root.render(<Harness initial="x" />));
    const view = await waitForEditor(container, "Task body");
    const content = view.contentDOM;
    await act(async () => root.render(<Harness initial="x" editing={false} />));
    expect(content.isConnected).toBe(false);
    expect(container.querySelector(".cm-editor")).toBeNull();
});

function pressKey(key: string) {
    act(() => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event); });
}

async function openInsertMenu() {
    await act(async () => { container.querySelector<HTMLButtonElement>(".md-insert-plus")!.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
}

// The test DOM has no real focus, so focus is stubbed on the view.
async function focusEditor(view: Awaited<ReturnType<typeof waitForEditor>>) {
    Object.defineProperty(view, "hasFocus", { configurable: true, get: () => true });
    await act(async () => view.dispatch({}));
}

test("the plus shows on an empty line while the editor has focus, and not on a line with text", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    expect(container.querySelector<HTMLButtonElement>(".md-insert-plus")!.hidden).toBe(true);
    await focusEditor(view);
    expect(container.querySelector<HTMLButtonElement>(".md-insert-plus")!.hidden).toBe(false);
    await setEditorText(view, "Text");
    expect(container.querySelector<HTMLButtonElement>(".md-insert-plus")!.hidden).toBe(true);
});

test("there is no plus while the field is read only", async () => {
    await act(async () => root.render(<Harness initial="" disabled />));
    await waitForEditor(container, "Task body");
    expect(container.querySelector<HTMLButtonElement>(".md-insert-plus")!.hidden).toBe(true);
});

test("choosing Table with a grid size inserts the table and Escape closes the menu", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    await openInsertMenu();
    for (let step = 0; step < 6; step++) pressKey("ArrowDown");
    pressKey("Enter");
    pressKey("ArrowRight");
    pressKey("Enter");
    expect(shownValue()).toBe("| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |");
    await setEditorText(view, "");
    await openInsertMenu();
    expect(container.querySelector(".md-insert-menu")).not.toBeNull();
    pressKey("Escape");
    expect(container.querySelector(".md-insert-menu")).toBeNull();
});

async function typeSlashText(view: Awaited<ReturnType<typeof waitForEditor>>, text: string) {
    await focusEditor(view);
    await act(async () => {
        const end = view.state.doc.length;
        view.dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length } });
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
}

test("a slash at the start of an empty line opens the insert menu", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    await typeSlashText(view, "/");
    expect(container.ownerDocument.querySelector(".md-insert-menu")).not.toBeNull();
});

test("a slash after other text on the line does not open the insert menu", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    await typeSlashText(view, "and/or");
    expect(container.ownerDocument.querySelector(".md-insert-menu")).toBeNull();
});

test("Escape closes the slash menu and leaves the slash in the value", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    await typeSlashText(view, "/");
    pressKey("Escape");
    expect(container.ownerDocument.querySelector(".md-insert-menu")).toBeNull();
    await typeSlashText(view, "home");
    expect(container.ownerDocument.querySelector(".md-insert-menu")).toBeNull();
    expect(shownValue()).toBe("/home");
});

async function settle() {
    for (let wait = 0; wait < 50 && container.textContent?.includes("Adding image"); wait++) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

// happy-dom has no layout, so the drop position is fixed to the offset the test asks for.
async function drop(view: Awaited<ReturnType<typeof waitForEditor>>, files: File[], target: HTMLElement, at: number) {
    view.posAtCoords = () => at;
    const event = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"], getData: () => "" } });
    await act(async () => { target.dispatchEvent(event as unknown as Event); });
    await settle();
    return event;
}

test("an image dropped on the editor element below the text is stored and inserted", async () => {
    await act(async () => root.render(<Harness initial="Intro" />));
    const view = await waitForEditor(container, "Task body");
    const event = await drop(view, [gif("d")], view.dom, 5);
    expect(event.defaultPrevented).toBe(true);
    expect(stored).toBe(1);
    expect(shownValue()).toBe(`Intro\n${reference(1)}\n`);
});

test("a file dropped while read only is prevented and stores nothing", async () => {
    await act(async () => root.render(<Harness initial="Intro" disabled />));
    const view = await waitForEditor(container, "Task body");
    const event = await drop(view, [gif("r")], view.contentDOM, 5);
    expect(event.defaultPrevented).toBe(true);
    expect(stored).toBe(0);
    expect(shownValue()).toBe("Intro");
});

test("a dropped text file is not inserted as its contents", async () => {
    await act(async () => root.render(<Harness initial="" />));
    const view = await waitForEditor(container, "Task body");
    const text = new window.File(["hello from a text file"], "notes.txt", { type: "text/plain" }) as unknown as File;
    await drop(view, [text], view.contentDOM, 0);
    expect(stored).toBe(0);
    expect(shownValue()).toBe("");
    expect(view.state.doc.toString()).toBe("");
});

test("a paste with the cursor inside inline code leaves the code whole", async () => {
    await act(async () => root.render(<Harness initial="Use `code` now" />));
    const view = await waitForEditor(container, "Task body");
    view.dispatch({ selection: { anchor: 7 } });
    await paste(view, [gif("c")]);
    expect(shownValue()).toBe(`Use \`code\`\n${reference(1)}\n now`);
});

test("a reference inside a fenced code block gets no preview", async () => {
    await act(async () => root.render(<Harness initial={"```\n" + reference(3) + "\n```"} />));
    const view = await waitForEditor(container, "Task body");
    view.dispatch({ selection: { anchor: 0 } });
    expect(container.querySelector(".cm-arc-image")).toBeNull();
});

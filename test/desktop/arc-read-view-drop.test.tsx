import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { ArcDocument } from "../../clients/ui/src/pages/arc/ArcDocument.tsx";
import { ArcTaskCreateView } from "../../clients/ui/src/pages/arc/NewTaskForm.tsx";
import type { ArcTaskCreateSource } from "../../clients/ui/src/pages/arc/create-source.ts";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import type { ArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { editorGlobals, editorView, waitForEditor } from "./editor-dom.ts";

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
        Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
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

function gif(name: string): File {
    return new File([new TextEncoder().encode("GIF89a" + name)], `${name}.gif`, { type: "image/gif" });
}

const reference = (n: number) => `![](arc-image:${String(n).padStart(64, "0")}.gif)`;
const shownValue = () => container.querySelector('[data-testid="value"]')?.textContent;
const alertText = () => container.querySelector('[role="alert"]')?.textContent;
const readView = () => container.querySelector<HTMLElement>(".arc-document-read")!;
const editButton = () => container.querySelector<HTMLButtonElement>("button.arc-edit-description")!;
const noop = () => {};

function delay(ms: number) {
    return act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

async function settle(done: () => boolean) {
    for (let wait = 0; wait < 100 && !done(); wait++) await delay(5);
}

function dispatchDrag(target: Element, type: "drop" | "dragover", files: File[], types: string[] = ["Files"]): Event {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files, types } });
    act(() => { target.dispatchEvent(event as unknown as Event); });
    return event;
}

// Flips editing on when onEdit runs, the way the task and epic owners do.
function EditHarness({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial);
    const [editing, setEditing] = useState(false);
    return <ArcSourcesProvider sources={{ arc }}>
        <ArcDocument label="Description" inputLabel="Task body" value={value} editing={editing} onEdit={() => setEditing(true)} onChange={setValue} />
        <output data-testid="value">{value}</output>
    </ArcSourcesProvider>;
}

// Waits, replaces the value with longer text, then opens, the way the epic summary loads before editing.
function SlowLoadHarness({ initial, longer }: { initial: string; longer: string }) {
    const [value, setValue] = useState(initial);
    const [editing, setEditing] = useState(false);
    const onEdit = () => {
        void (async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            setValue(longer);
            setEditing(true);
        })();
    };
    return <ArcSourcesProvider sources={{ arc }}>
        <ArcDocument label="Summary" inputLabel="Epic summary" value={value} editing={editing} onEdit={onEdit} onChange={setValue} />
        <output data-testid="value">{value}</output>
    </ArcSourcesProvider>;
}

// Accepts only a plain edit, so a drop never opens the editor.
function StuckHarness({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial);
    const [editing, setEditing] = useState(false);
    return <ArcSourcesProvider sources={{ arc }}>
        <ArcDocument label="Description" inputLabel="Task body" value={value} editing={editing}
            onEdit={(dropped) => { if (!dropped) setEditing(true); }} onChange={setValue} />
        <output data-testid="value">{value}</output>
    </ArcSourcesProvider>;
}

function CreateHarness({ initial, droppedImages }: { initial: string; droppedImages?: Parameters<typeof ArcTaskCreateView>[0]["droppedImages"] }) {
    const [body, setBody] = useState(initial);
    return <ArcSourcesProvider sources={{ arc }}>
        <ArcTaskCreateView source={{} as ArcTaskCreateSource} title="Task" body={body} priority={0} project={null}
            state={{ phase: "idle", message: null }} onTitleChange={noop} onBodyChange={setBody} onPriorityChange={noop}
            onProjectChange={noop} onSubmit={noop} onRefresh={noop} onCancel={noop} onAssigneeChange={noop} droppedImages={droppedImages} />
        <output data-testid="value">{body}</output>
    </ArcSourcesProvider>;
}

test("an image dropped before the editor has ever loaded goes above a code block that was never closed", async () => {
    await act(async () => root.render(<EditHarness initial={"Before\n\n```ts\nconst a = 1;"} />));
    dispatchDrag(readView(), "drop", [gif("a")]);
    await waitForEditor(container, "Task body");
    const expected = `Before\n\n${reference(1)}\n\`\`\`ts\nconst a = 1;`;
    await settle(() => shownValue() === expected);
    expect(shownValue()).toBe(expected);
});

test("a drop on the read view opens the editor and the images land after the old text", async () => {
    await act(async () => root.render(<EditHarness initial="Old text" />));
    dispatchDrag(readView(), "drop", [gif("a")]);
    await waitForEditor(container, "Task body");
    await settle(() => shownValue() === `Old text\n${reference(1)}\n`);
    expect(shownValue()).toBe(`Old text\n${reference(1)}\n`);
});

test("images dropped before a slow load lands after the longer text that replaces the value", async () => {
    await act(async () => root.render(<SlowLoadHarness initial="Short" longer="A longer summary" />));
    dispatchDrag(readView(), "drop", [gif("a")]);
    await waitForEditor(container, "Epic summary");
    await settle(() => shownValue() === `A longer summary\n${reference(1)}\n`);
    expect(shownValue()).toBe(`A longer summary\n${reference(1)}\n`);
});

test("without onEdit the drop is swallowed and nothing is stored", async () => {
    await act(async () => root.render(<ArcDocument label="Description" inputLabel="Task body" value="Archived" editing={false} onChange={noop} />));
    const dragOver = dispatchDrag(readView(), "dragover", [gif("a")]);
    const drop = dispatchDrag(readView(), "drop", [gif("a")]);
    await delay(20);
    expect(dragOver.defaultPrevented).toBe(true);
    expect(drop.defaultPrevented).toBe(true);
    expect(stored).toBe(0);
    expect(editorView(container, "Task body")).toBeNull();
});

test("a text file drop keeps the editor closed and shows the notice", async () => {
    await act(async () => root.render(<EditHarness initial="Old text" />));
    const text = new File(["notes"], "notes.txt", { type: "text/plain" });
    const drop = dispatchDrag(readView(), "drop", [text]);
    await delay(20);
    expect(drop.defaultPrevented).toBe(true);
    expect(editorView(container, "Task body")).toBeNull();
    expect(stored).toBe(0);
    expect(alertText()).toBe("1 file was not PNG, JPEG, GIF or WebP images and was skipped.");
});

test("a drop that never opens the editor is not added by a later plain Edit", async () => {
    await act(async () => root.render(<StuckHarness initial="Old text" />));
    dispatchDrag(readView(), "drop", [gif("a")]);
    await delay(20);
    expect(editorView(container, "Task body")).toBeNull();
    await act(async () => editButton().click());
    await waitForEditor(container, "Task body");
    await delay(30);
    expect(shownValue()).toBe("Old text");
    expect(stored).toBe(0);
});

test("a drop on the create view's description adds the images at the end of the body", async () => {
    await act(async () => root.render(<CreateHarness initial="Body text" droppedImages={{ images: [gif("a")], notImages: 0, overflow: 0 }} />));
    await settle(() => shownValue() === `Body text\n${reference(1)}\n`);
    expect(shownValue()).toBe(`Body text\n${reference(1)}\n`);
});

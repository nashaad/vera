import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { Markdown } from "../../clients/ui/src/session/Markdown.tsx";
import { ArcDocument } from "../../clients/ui/src/pages/arc/ArcDocument.tsx";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import type { ArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { installDOM } from "../dom.ts";
import { waitForEditor } from "./editor-dom.ts";

// Tables render through a sanitizer that happy-dom cannot parse, so this file runs on jsdom.
// The sanitizer binds to the first window it sees, so one window serves the whole file.
let restoreDOM: () => void;
let container: HTMLElement;
let root: Root;

const arc = { status: async () => ({ state: "ready" }), getImage: async () => null } as unknown as ArcSource;
const tableText = "| Name | Role |\n| ---- | ---- |\n| Ada | Maths |";

beforeAll(() => {
    restoreDOM = installDOM();
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    Object.defineProperty(globalThis, "getSelection", { configurable: true, writable: true, value: window.getSelection.bind(window) });
});

afterAll(() => {
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.deleteProperty(globalThis, "getSelection");
    restoreDOM();
});

beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
});

function Harness({ initial, maxLength }: { initial: string; maxLength?: number }) {
    const [value, setValue] = useState(initial);
    return <ArcSourcesProvider sources={{ arc }}>
        <ArcDocument label="Description" inputLabel="Task body" value={value} editing maxLength={maxLength} onChange={setValue} />
        <output>{value}</output>
    </ArcSourcesProvider>;
}

const shownValue = () => container.querySelector("output")!.textContent;
const headers = () => [...container.querySelectorAll(".notes-table th")].map((cell) => cell.textContent);
const modeButton = (name: string) => [...container.querySelectorAll<HTMLButtonElement>(".arc-md-mode button")].find((button) => button.textContent === name)!;

async function openField(initial: string, maxLength?: number) {
    await act(async () => root.render(<Harness initial={initial} maxLength={maxLength} />));
    const view = await waitForEditor(container, "Task body");
    await act(async () => { view.dispatch({ selection: { anchor: 0 } }); });
    return view;
}

async function editFirstBodyCell(text: string) {
    const cell = container.querySelectorAll<HTMLElement>(".notes-table td")[0]!;
    await act(async () => { cell.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    const input = document.querySelector<HTMLInputElement>("input.notes-cell-input")!;
    await act(async () => { input.value = text; input.dispatchEvent(new window.Event("input", { bubbles: true })); });
    return input;
}

test("Formatted view shows a table, Markdown view shows its source, and Formatted shows it again", async () => {
    const view = await openField(`Intro\n\n${tableText}\n\nEnd`);
    expect(headers()).toEqual(["Name", "Role"]);
    await act(async () => { modeButton("Markdown").click(); });
    expect(container.querySelector(".notes-table")).toBeNull();
    expect(view.contentDOM.textContent).toContain("| Name | Role |");
    await act(async () => { modeButton("Formatted").click(); });
    expect(headers()).toEqual(["Name", "Role"]);
});

test("clicking a body cell opens the cell editor and typing changes the field value", async () => {
    await openField(`Intro\n\n${tableText}\n\nEnd`);
    const input = await editFirstBodyCell("Ada L");
    expect(input.getAttribute("aria-label")).toBe("Edit table cell");
    expect(shownValue()).toContain("| Ada L | Maths |");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(container.querySelectorAll(".notes-table td.notes-cell-editing").length).toBe(1);
    expect(container.querySelector(".notes-table td.notes-cell-editing")!.textContent).toContain("Ada L");
    expect(document.querySelector(".cm-md-table-bar")).not.toBeNull();
    input.onblur = null;
    input.remove();
});

test("the edited cell shows its text again after Enter", async () => {
    await openField(`Intro\n\n${tableText}\n\nEnd`);
    const input = await editFirstBodyCell("Ada Edited");
    await act(async () => { input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(document.querySelector("input.notes-cell-input")).toBeNull();
    expect(container.querySelectorAll(".notes-cell-editing").length).toBe(0);
    expect(container.querySelector(".notes-table td")!.textContent).toContain("Ada Edited");
});

test("a cell edit past the length limit is refused", async () => {
    await openField(`Intro\n\n${tableText}\n\nEnd`, `Intro\n\n${tableText}\n\nEnd`.length);
    const input = await editFirstBodyCell("Ada Lovelace");
    expect(shownValue()).not.toContain("Lovelace");
    input.onblur = null;
    input.remove();
});

test("a table inserted from the plus menu renders as a table once the cursor leaves it", async () => {
    const view = await openField("");
    await act(async () => { container.querySelector<HTMLButtonElement>(".md-insert-plus")!.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    const press = (key: string) => act(() => { document.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    for (let step = 0; step < 6; step++) await press("ArrowDown");
    await press("Enter");
    await press("Enter");
    expect(container.querySelector(".notes-table")).toBeNull();
    await act(async () => {
        const end = view.state.doc.length;
        view.dispatch({ changes: { from: end, insert: "\n\nAfter" }, selection: { anchor: end + 7 } });
    });
    expect(headers().length).toBeGreaterThan(0);
});

test("the align buttons are icons named by aria-label and still align the column", async () => {
    await openField(`Intro\n\n${tableText}\n\nEnd`);
    const input = await editFirstBodyCell("Ada");
    const bar = document.querySelector(".cm-md-table-bar")!;
    for (const label of ["Align left", "Align center", "Align right"]) {
        const button = bar.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
        expect(button.title).toBe(label);
        expect(button.textContent).toBe("");
        expect(button.querySelector("svg path")).not.toBeNull();
    }
    expect(bar.querySelector("button[aria-label='Add row']")).toBeNull();
    expect([...bar.querySelectorAll("button")].filter((button) => button.textContent).map((button) => button.textContent))
        .toEqual(["Add row", "Add column", "Delete row", "Delete column", "Edit source"]);
    await act(async () => { bar.querySelector<HTMLButtonElement>('button[aria-label="Align right"]')!.click(); });
    expect(shownValue()).toContain("---:");
    input.onblur = null;
    input.remove();
});

test("an Arc read view table carries the Arc scoping class and chat Markdown does not", async () => {
    await act(async () => root.render(<>
        <ArcSourcesProvider sources={{ arc }}>
            <ArcDocument label="Description" inputLabel="Task body" value={tableText} editing={false} onChange={() => {}} />
        </ArcSourcesProvider>
        <div id="chat"><Markdown text={tableText} /></div>
    </>));
    expect(container.querySelector(".arc-document-read.arc-read-tables table")).not.toBeNull();
    expect(container.querySelector("#chat table")).not.toBeNull();
    expect(container.querySelector("#chat .arc-read-tables")).toBeNull();
});

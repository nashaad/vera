import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { createConflictBoxes, type ConflictBox, type ConflictBoxes } from "../../../extensions/notes/browser/conflict-boxes.ts";
import { addRemoteMarks, remoteMarks } from "../../../extensions/notes/browser/remote-marks.ts";
import type { ConflictChoice, NoteConflict } from "../../../extensions/notes/types.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

const conflict: NoteConflict = {
    id: 7, doc: "note", rev: 2, at: 0, blockId: null, kept: "their crow", base: "old crow",
    mine: "blue crow", suggested: "red crow", author: "agent:crow", state: "open", createdAt: 1,
};

describe("conflict boxes", () => {
    let restore: () => void;
    let buffer: EditorBuffer;
    let view: EditorView;
    let boxes: ConflictBoxes;
    let calls: Array<[number, ConflictChoice, string | undefined]>;
    beforeEach(() => {
        restore = installDOM();
        calls = [];
        boxes = createConflictBoxes((id, choice, text) => calls.push([id, choice, text]));
        const parent = document.createElement("div");
        document.body.append(parent);
        buffer = new EditorBuffer(parent, "their crow\nnext line", () => {}, undefined, [remoteMarks, boxes.extension], { source: true });
        view = buffer.view;
    });
    afterEach(() => { buffer.destroy(); restore(); });
    function show(overrides: Partial<ConflictBox> = {}): void {
        boxes.update(view, [{ conflict, anchor: 10, ...overrides }]);
    }
    function button(label: string): HTMLButtonElement {
        const found = Array.from(view.dom.querySelectorAll("button")).find(item => item.textContent === label);
        if (!found) throw new Error(`Missing button ${label}`);
        return found;
    }

    test("@core shares conflict styling while keeping editor state separate", () => {
        const first = boxes.extension as readonly unknown[];
        for (let index = 0; index < 50; index++) {
            const next = createConflictBoxes(() => {}).extension as readonly unknown[];
            expect(next[0]).not.toBe(first[0]);
            expect(next[1]).toBe(first[1]);
        }
    });

    test("places safe word-diff content after its line without affecting editor state or marks", () => {
        addRemoteMarks(view, [{ start: 0, end: 10, author: "person", rev: 2 }]);
        view.dispatch({ selection: { anchor: 3 } });
        show({ conflict: { ...conflict, mine: "<img src=x> crow" } });
        const line = view.dom.querySelector(".cm-line")!;
        const box = view.dom.querySelector(".notes-conflict-box")!;
        expect(line.nextElementSibling).toBe(box.parentElement);
        expect(box.querySelector("img")).toBeNull();
        expect(box.querySelector(".notes-conflict-added")?.textContent).toContain("<img");
        expect(view.dom.querySelector(".notes-remote-label")?.textContent).toBe("person, rev 2");
        expect(buffer.getText()).toBe("their crow\nnext line");
        expect(view.state.selection.main.head).toBe(3);
        expect(undo(view)).toBe(false);
        boxes.update(view, []);
        expect(view.dom.querySelector(".notes-conflict-box")).toBeNull();
        expect(view.dom.querySelector(".notes-remote-label")).not.toBeNull();
    });

    test("uses the kept revision author", () => {
        show({ conflict: { ...conflict, author: "person", keptAuthor: "agent:deck" } });
        expect(view.dom.querySelector(".notes-conflict-header")?.textContent).toBe("Conflict with agent:deck");
        show({ conflict: { ...conflict, author: "agent:deck", keptAuthor: "person" } });
        expect(view.dom.querySelector(".notes-conflict-header")?.textContent).toBe("Conflict with person");
    });

    test("@core does not use the saver when the kept author is unknown", () => {
        for (const keptAuthor of [null, undefined]) {
            show({ conflict: { ...conflict, author: "agent:saver", keptAuthor } });
            expect(view.dom.querySelector(".notes-conflict-header")?.textContent).toBe("Conflict");
        }
    });

    test("chooses once and prevents duplicate actions", () => {
        show();
        button("Use mine").click();
        button("Keep theirs").click();
        expect(calls).toEqual([[7, "mine", undefined]]);
    });

    test("edits, cancels, and applies textarea content", () => {
        show();
        button("Edit").click();
        const textarea = view.dom.querySelector("textarea")!;
        expect(textarea.value).toBe("blue crow");
        textarea.value = "pirate crow";
        button("Cancel").click();
        expect(calls).toEqual([]);
        button("Edit").click();
        view.dom.querySelector("textarea")!.value = "pirate crow";
        button("Apply").click();
        expect(calls).toEqual([[7, "edited", "pirate crow"]]);
    });

    test("@core shows deleted text in conflict rows", () => {
        show({
            conflict: { ...conflict, base: "", mine: "", suggested: "" },
            refusal: { code: "paragraph_changed", currentText: "" },
        });
        const rows = Array.from(view.dom.querySelectorAll(".notes-conflict-text"));
        expect(rows.map(row => row.textContent)).toEqual(["(deleted)", "(deleted)", "(deleted)", "(deleted)"]);
        expect(button("Use suggested").disabled).toBe(true);
    });

    test("disables unavailable suggestions and busy actions", () => {
        show({ conflict: { ...conflict, suggested: null } });
        expect(button("Use suggested").disabled).toBe(true);
        button("Keep theirs").click();
        expect(calls).toEqual([[7, "theirs", undefined]]);
        show({ busy: true });
        expect(Array.from(view.dom.querySelectorAll("button")).every(item => item.disabled)).toBe(true);
    });

    test("shows unanchored and changed refusals in the same box", () => {
        show({ conflict: { ...conflict, at: null } });
        expect(view.dom.textContent).toContain("cannot be located");
        expect(button("Keep theirs").disabled).toBe(false);
        expect(button("Use mine").disabled).toBe(true);
        expect(button("Use suggested").disabled).toBe(true);
        expect(button("Edit").disabled).toBe(true);
        show({ refusal: { code: "paragraph_changed", currentText: "new <crow>" } });
        expect(view.dom.querySelectorAll(".notes-conflict-box")).toHaveLength(1);
        expect(view.dom.textContent).toContain("new <crow>");
        expect(view.dom.textContent).toContain("This paragraph has changed since the conflict was recorded. Copy what you need from your draft, then choose Keep theirs.");
        expect(view.dom.querySelector("crow")).toBeNull();
        expect(button("Keep theirs").disabled).toBe(false);
        for (const label of ["Use mine", "Use suggested", "Edit"]) expect(button(label).disabled).toBe(true);
        const draft = view.dom.querySelector<HTMLElement>('[aria-label="Conflict draft"]')!;
        expect(draft.textContent).toBe("blue crow");
        expect(draft.getAttribute("aria-readonly")).toBe("true");
        const input = new Event("beforeinput", { cancelable: true });
        draft.dispatchEvent(input);
        expect(input.defaultPrevented).toBe(true);
        show({ refusal: { code: "conflict_unanchored" } });
        expect(button("Edit").disabled).toBe(true);
    });

    test("a refused edited draft stays copyable before its choices return", () => {
        show({ editDraft: "unfinished pirate", refusal: { code: "paragraph_changed", currentText: "raven" } });
        const textarea = view.dom.querySelector<HTMLTextAreaElement>("textarea")!;
        expect(textarea.value).toBe("unfinished pirate");
        expect(textarea.readOnly).toBe(true);
        expect(button("Apply").disabled).toBe(true);
        expect(button("Keep theirs").disabled).toBe(false);
        expect(button("Keep theirs").parentElement?.hidden).toBe(true);
        button("Apply").click();
        expect(calls).toEqual([]);
        button("Cancel").click();
        expect(button("Keep theirs").parentElement?.hidden).toBe(false);
        button("Keep theirs").click();
        expect(calls).toEqual([[7, "theirs", undefined]]);
    });

    test("maps box positions across document changes", () => {
        show();
        view.dispatch({ changes: { from: 0, insert: "first\n" } });
        const lines = view.dom.querySelectorAll(".cm-line");
        expect(lines[1]!.nextElementSibling?.classList.contains("notes-conflict-wrapper")).toBe(true);
        expect(lines[1]!.nextElementSibling?.querySelector(".notes-conflict-box")).not.toBeNull();
    });
});

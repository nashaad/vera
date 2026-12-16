import { afterEach, beforeEach, expect, test } from "bun:test";
import { editTags, typedTag } from "../../../extensions/notes/browser/discovery-tags.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { installDOM } from "../../dom.ts";

let restore: () => void;
let host: HTMLElement;

beforeEach(() => {
    restore = installDOM();
    window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
    window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event("close")); };
    host = document.createElement("div");
    document.body.append(host);
});

afterEach(() => {
    host.remove();
    restore();
});

function fakeApi(addTag: () => Promise<unknown>): NotesApi {
    return {
        noteTags: async () => [],
        addTag,
        removeTag: async () => undefined,
    } as unknown as NotesApi;
}

function submit(dialog: HTMLDialogElement, value: string): HTMLInputElement {
    const input = dialog.querySelector<HTMLInputElement>("input")!;
    input.value = value;
    dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    return input;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("text typed while a tag saves stays in the field", async () => {
    let finish!: () => void;
    const api = fakeApi(() => new Promise<void>(resolve => { finish = resolve; }));
    editTags(host, api, { id: "n1", title: "Tagged" }, () => {});
    const dialog = host.querySelector("dialog")!;
    const input = submit(dialog, "survey");
    input.value = "draft";
    finish();
    await settle();
    expect(input.value).toBe("draft");
});

test("the field clears once the saved tag is still what it holds", async () => {
    const api = fakeApi(async () => undefined);
    editTags(host, api, { id: "n1", title: "Tagged" }, () => {});
    const dialog = host.querySelector("dialog")!;
    const input = submit(dialog, "  chart ");
    await settle();
    expect(input.value).toBe("");
});

test("a leading # is dropped and each rejected entry says why", () => {
    expect(typedTag(" #idea ", [])).toEqual({ tag: "idea" });
    expect(typedTag("##idea", [])).toEqual({ tag: "idea" });
    expect(typedTag("   ", [])).toEqual({ problem: "Type a tag name." });
    expect(typedTag("#", [])).toEqual({ problem: "Type a tag name." });
    expect(typedTag("x".repeat(121), [])).toEqual({ problem: "Tags are at most 120 characters." });
    expect(typedTag("Idea", ["idea"])).toEqual({ problem: "Already tagged #Idea." });
});

test("a rejected entry shows its message next to the field and saves nothing", async () => {
    const saved: string[] = [];
    const api = fakeApi(async () => { saved.push("called"); });
    editTags(host, api, { id: "n1", title: "Tagged" }, () => {});
    const dialog = host.querySelector("dialog")!;
    submit(dialog, "   ");
    await settle();
    const alert = dialog.querySelector("[role=alert]")!;
    expect(alert.textContent).toBe("Type a tag name.");
    expect(alert.previousElementSibling?.tagName).toBe("FORM");
    expect(saved).toEqual([]);
});

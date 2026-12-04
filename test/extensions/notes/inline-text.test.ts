import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderTableInline } from "../../../extensions/notes/browser/inline-text.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

let restoreDOM: () => void;

beforeEach(() => { restoreDOM = installDOM(); });
afterEach(() => { restoreDOM(); });

test("@core table cells render inline formatting without changing source", () => {
    const parent = document.createElement("span");
    const source = "**bold _nested_** ~~old~~ `code` [crow](https://example.test) [[nest#^abc]] \\|";
    renderTableInline(parent, source, 50, true);
    expect(parent.querySelector(".cm-note-bold")?.textContent).toBe("bold nested");
    expect(parent.querySelector(".cm-note-italic")?.textContent).toBe("nested");
    expect(parent.querySelector(".cm-note-strike")?.textContent).toBe("old");
    expect(parent.querySelector(".cm-note-inline-code")?.textContent).toBe("code");
    expect(parent.querySelector(".cm-note-link")?.textContent).toBe("crow");
    const note = parent.querySelector<HTMLElement>("[data-note-from]");
    expect(note?.textContent).toBe("nest");
    expect(note?.dataset.noteFrom).toBe(String(50 + source.indexOf("[[nest")));
    expect(parent.textContent).toEndWith(" |");
});

test("@core table inline rendering treats HTML as text and respects escapes", () => {
    const parent = document.createElement("span");
    renderTableInline(parent, "<img src=x onerror=alert(1)> \\*literal\\* \\|", 0, true);
    expect(parent.querySelector("img")).toBeNull();
    expect(parent.textContent).toBe("<img src=x onerror=alert(1)> *literal* |");
});

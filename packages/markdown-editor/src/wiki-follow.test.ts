import { expect, test } from "bun:test";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { wikiLinkAt } from "./wiki-follow";

function stateOf(text: string): EditorState {
    return EditorState.create({ doc: text, extensions: [markdown()] });
}

test("wikiLinkAt returns the raw target for a position inside a link", () => {
    const state = stateOf("See [[Crow#^first|the bird]] and [[Lark]].\n");
    const at = state.doc.toString().indexOf("Crow");
    expect(wikiLinkAt(state, at)).toEqual({ target: "Crow#^first|the bird", from: 4, to: 28 });
    expect(wikiLinkAt(state, state.doc.toString().indexOf("Lark"))?.target).toBe("Lark");
    expect(wikiLinkAt(state, 1)).toBeNull();
});

test("wikiLinkAt ignores links inside code", () => {
    const state = stateOf("`[[Crow]]`\n\n```\n[[Lark]]\n```\n");
    expect(wikiLinkAt(state, state.doc.toString().indexOf("Crow"))).toBeNull();
    expect(wikiLinkAt(state, state.doc.toString().indexOf("Lark"))).toBeNull();
});

test("wikiLinkAt returns heading and block links into the same note", () => {
    const state = stateOf("See [[#Sec One]] and [[#^first|above]] but not [[#]].\n");
    const text = state.doc.toString();
    expect(wikiLinkAt(state, text.indexOf("Sec"))?.target).toBe("#Sec One");
    expect(wikiLinkAt(state, text.indexOf("above"))?.target).toBe("#^first|above");
    expect(wikiLinkAt(state, text.indexOf("[[#]]") + 2)).toBeNull();
});

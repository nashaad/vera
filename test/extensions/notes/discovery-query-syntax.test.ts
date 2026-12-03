import { expect, test } from "bun:test";
import { composeQuery, parseQuery, SCOPE_ERROR, TITLE_ERROR } from "../../../extensions/notes/browser/discovery-query-syntax.ts";

test("plain words search every folder", () => {
    expect(parseQuery("needle reef")).toEqual({ bodyOnly: false, text: "needle reef", title: "", scope: "all", error: "" });
});

test("qualifiers set the scope, title and text field", () => {
    expect(parseQuery('field:text in:here title:"watch log" brass')).toEqual({ bodyOnly: true, text: "brass", title: "watch log", scope: "here", error: "" });
    expect(parseQuery("in:all title:reef").title).toBe("reef");
});

test("malformed qualifiers explain the accepted forms", () => {
    expect(parseQuery("in:here in:all").error).toBe(SCOPE_ERROR);
    expect(parseQuery("in:there").error).toBe(SCOPE_ERROR);
    expect(parseQuery("title:").error).toBe(TITLE_ERROR);
    expect(parseQuery('title:"open').error).toBe(TITLE_ERROR);
    expect(parseQuery("title:a title:b").error).toBe(TITLE_ERROR);
    expect(parseQuery("title:--").error).toBe(TITLE_ERROR);
});

test("composed bar fields parse back to the same search", () => {
    const raw = composeQuery({ scope: "here", field: "title", title: 'Watch "log"', words: "brass sight" });
    expect(raw).toBe('in:here title:"Watch log" brass sight');
    expect(parseQuery(raw)).toEqual({ bodyOnly: false, text: "brass sight", title: "Watch log", scope: "here", error: "" });
    expect(composeQuery({ scope: "all", field: "text", title: "ignored", words: "reef" })).toBe("field:text reef");
    expect(composeQuery({ scope: "all", field: "any", title: "", words: "" })).toBe("");
});

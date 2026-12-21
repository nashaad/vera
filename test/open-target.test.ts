import { expect, test } from "bun:test";

import { isOpenTarget, openLink, readOpenTarget, type OpenTarget } from "../src/open-target.ts";

const NOTE_ID = "note_01HZX3K9M2Q4R5S6T7V8W9XYZ0";
const CHAT_ID = "3f2b8c1e-5a4d-4e6f-9b0a-1c2d3e4f5a6b";

test("@core a bare id, a kind prefix and a link name the same item", () => {
    const expected: OpenTarget = { kind: "task", id: "mbp-324" };
    expect(readOpenTarget("mbp-324")).toEqual(expected);
    expect(readOpenTarget("task:mbp-324")).toEqual(expected);
    expect(readOpenTarget("vera://task/mbp-324")).toEqual(expected);
});

test("each kind is read from its bare id, its prefix and its link", () => {
    for (const [kind, id] of [["task", "mbp-324"], ["note", NOTE_ID], ["chat", CHAT_ID]] as const) {
        expect(readOpenTarget(id)).toEqual({ kind, id });
        expect(readOpenTarget(`${kind}:${id}`)).toEqual({ kind, id });
        expect(readOpenTarget(`vera://${kind}/${id}`)).toEqual({ kind, id });
        expect(openLink({ kind, id })).toBe(`vera://${kind}/${id}`);
    }
});

test("an id under the wrong kind is refused", () => {
    expect(readOpenTarget(`note:mbp-324`)).toBeUndefined();
    expect(readOpenTarget(`task:${NOTE_ID}`)).toBeUndefined();
    expect(readOpenTarget(`chat:mbp-324`)).toBeUndefined();
    expect(readOpenTarget(`vera://chat/${NOTE_ID}`)).toBeUndefined();
    expect(readOpenTarget("vera://widget/mbp-324")).toBeUndefined();
});

test("task ids and chat ids are never read as each other", () => {
    expect(readOpenTarget("mbp-324")?.kind).toBe("task");
    expect(readOpenTarget(CHAT_ID)?.kind).toBe("chat");
    expect(readOpenTarget("sable-delta-0123456789abcdef")?.kind).toBe("chat");
    expect(isOpenTarget({ kind: "chat", id: "mbp-324" })).toBe(false);
    expect(isOpenTarget({ kind: "task", id: CHAT_ID })).toBe(false);
});

test("lower case ids are read and upper case ids are not", () => {
    expect(readOpenTarget("MBP-324")).toBeUndefined();
    expect(readOpenTarget("vera://task/MBP-324")).toBeUndefined();
    expect(readOpenTarget("vera://task/mbp-324")).toBeDefined();
    expect(readOpenTarget(CHAT_ID.toUpperCase())?.kind).toBe("chat");
});

test("one trailing slash is dropped from a link and from nothing else", () => {
    expect(readOpenTarget("vera://task/mbp-324/")).toEqual({ kind: "task", id: "mbp-324" });
    expect(readOpenTarget("vera://task/mbp-324//")).toBeUndefined();
    expect(readOpenTarget("task:mbp-324/")).toBeUndefined();
});

test("a query string, a fragment or extra path is refused", () => {
    expect(readOpenTarget("vera://task/mbp-324?tab=notes")).toBeUndefined();
    expect(readOpenTarget("vera://task/mbp-324#top")).toBeUndefined();
    expect(readOpenTarget("vera://task/mbp-324/notes")).toBeUndefined();
    expect(readOpenTarget("mbp-324?x=1")).toBeUndefined();
});

test("empty, over-long and blank text is refused", () => {
    expect(readOpenTarget("")).toBeUndefined();
    expect(readOpenTarget("vera://")).toBeUndefined();
    expect(readOpenTarget("task:")).toBeUndefined();
    expect(readOpenTarget(" mbp-324")).toBeUndefined();
    expect(readOpenTarget(`vera://task/mbp-${"1".repeat(200)}`)).toBeUndefined();
    expect(isOpenTarget({ kind: "task", id: "a".repeat(129) })).toBe(false);
});

test("isOpenTarget checks the shape of the value", () => {
    expect(isOpenTarget({ kind: "task", id: "mbp-324" })).toBe(true);
    expect(isOpenTarget(null)).toBe(false);
    expect(isOpenTarget("mbp-324")).toBe(false);
    expect(isOpenTarget({ kind: "task" })).toBe(false);
    expect(isOpenTarget({ kind: "other", id: "mbp-324" })).toBe(false);
    expect(isOpenTarget({ kind: "task", id: 324 })).toBe(false);
});

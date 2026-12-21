import { expect, test } from "bun:test";
import { pageTargetQuery } from "../../src/sdk/page-open.ts";
import { pageFramePath, resolvePageRequest } from "../../clients/ui/src/pagepane/resolve-request.ts";
import { isPageServerFrameUrl } from "../../clients/desktop/src/page-server-frame.ts";

test("page requests resolve only listed canonical paths", () => {
    const page = { extensionId: "vera.notes", pageId: "editor", label: "Editor", path: "/x/vera.notes/editor" };
    expect(resolvePageRequest([page], "vera.notes", "editor", { id: "crow" })).toEqual({ page, path: "/x/vera.notes/editor?id=crow" });
    expect(resolvePageRequest([page], "vera.notes", "missing", undefined)).toBeUndefined();
    expect(resolvePageRequest([page], "vera.other", "editor", undefined)).toBeUndefined();
    expect(resolvePageRequest([page], "vera.notes", "editor", { id: 1 })).toBeUndefined();
});

test("a page opened with a long query remains eligible for its desktop context", () => {
    const page = { extensionId: "vera.notes", pageId: "editor", label: "Editor", path: "/x/vera.notes/editor" };
    const opened = resolvePageRequest([page], "vera.notes", "editor", { first: "a".repeat(3995), second: "b".repeat(3995) });
    expect(opened).toBeDefined();
    expect(opened!.path.length).toBeGreaterThan(2000);
    const framePath = pageFramePath(opened!.path);
    expect(framePath).toBe(page.path);
    expect(isPageServerFrameUrl(`http://127.0.0.1:8192${opened!.path}`, "http://127.0.0.1:8192/", framePath)).toBe(true);
    expect(isPageServerFrameUrl(`http://127.0.0.1:8193${opened!.path}`, "http://127.0.0.1:8192/", framePath)).toBe(false);
});

test("page opening validates bounded plain string queries", () => {
    expect(pageTargetQuery(undefined)).toBe("");
    expect(pageTargetQuery({ note: "crow's map" })).toBe("note=crow%27s+map");
    expect(pageTargetQuery({ x: 1 })).toBeUndefined();
    expect(pageTargetQuery(Object.create({ inherited: "x" }))).toBeUndefined();
    expect(pageTargetQuery({ get x() { return "x"; } })).toBeUndefined();
    expect(pageTargetQuery(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [String(i), "x"])))).toBeUndefined();
    expect(pageTargetQuery({ ["é".repeat(65)]: "x" })).toBeUndefined();
    expect(pageTargetQuery({ x: "é".repeat(2049) })).toBeUndefined();
    expect(pageTargetQuery({ x: "é".repeat(1500) })).toBeUndefined();
});

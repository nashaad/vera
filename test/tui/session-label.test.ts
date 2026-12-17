import { describe, expect, test } from "bun:test";
import { sessionLabel } from "../../clients/tui/session-label.ts";

describe("sessionLabel", () => {
    test("prefers the title", () => {
        expect(sessionLabel({ title: "Fix the parser", handle: "quiet-reef:fdb3", id: "fdb3aaaa-1111" }))
            .toBe("Fix the parser");
    });

    test("falls back to the handle when there is no title", () => {
        expect(sessionLabel({ handle: "quiet-reef:fdb3", id: "fdb3aaaa-1111" })).toBe("quiet-reef:fdb3");
    });

    test("falls back to the first 8 characters of the id when there is no title or handle", () => {
        expect(sessionLabel({ id: "fdb3aaaa-1111-2222" })).toBe("fdb3aaaa");
    });

    test("treats an empty title as missing", () => {
        expect(sessionLabel({ title: "", handle: "quiet-reef:fdb3", id: "fdb3aaaa-1111" })).toBe("quiet-reef:fdb3");
        expect(sessionLabel({ title: "", id: "fdb3aaaa-1111" })).toBe("fdb3aaaa");
    });

    test("treats an empty handle as missing", () => {
        expect(sessionLabel({ handle: "", id: "fdb3aaaa-1111" })).toBe("fdb3aaaa");
    });
});

import { describe, expect, test } from "bun:test";
import { safeItemId } from "../../../extensions/notes/image-validation.ts";

describe("note image validation", () => {
    test("accepts image identifiers and rejects traversal", () => {
        expect(safeItemId("img_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(true);
        expect(safeItemId("img_../../secret")).toBe(false);
    });

});

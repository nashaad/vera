import { describe, expect, test } from "bun:test";

import { decodeDataUrl } from "./arc-image.tsx";

describe("decodeDataUrl", () => {
    test("returns the mime type and the decoded bytes", () => {
        const { bytes, mime } = decodeDataUrl("data:image/png;base64,AQID/w==");
        expect(mime).toBe("image/png");
        expect([...bytes]).toEqual([1, 2, 3, 255]);
    });
});

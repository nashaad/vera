import { expect, test } from "bun:test";
import { CONTEXT_PAGE_MAX_BYTES, pageContext } from "../../src/core-extensions/context/context-data.ts";
import type { ContextMeasurement } from "../../src/engine/context-measurement.ts";

test("escaped strings fit the page and retain a continuation", () => {
    const huge = "\u0000\ud800".repeat(10000);
    const components = Array.from({ length: 60 }, (_, index) => ({
        kind: "message" as const, id: huge + index, owner: huge, source: huge,
        displayName: huge, count: 1, estimatedTokens: 4096,
    }));
    const measurement: ContextMeasurement = { tokens: 1, estimated: true, projection: { estimatedTokens: 1, components } };
    let cursor;
    let count = 0;
    do {
        const page = pageContext(measurement, "Messages", cursor);
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(CONTEXT_PAGE_MAX_BYTES);
        expect(page.items.length).toBeGreaterThan(0);
        expect(page.items.every((item) => item.truncated)).toBe(true);
        count += page.items.length;
        cursor = page.next;
    } while (cursor !== undefined);
    expect(count).toBe(60);
});

import { expect, test } from "bun:test";
import { emptyPreview } from "../preview";

// New boards and corrupt drawings are stored with this exact string, so a change here changes what an empty card shows.
test("emptyPreview is the exact placeholder markup", () => {
    expect(emptyPreview()).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100" preserveAspectRatio="xMidYMid meet"><text x="80" y="54" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#8a8f98">Empty drawing</text></svg>',
    );
});

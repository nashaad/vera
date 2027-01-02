import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { feedbackFlagIn } from "../../clients/desktop/src/feedback-flag.ts";

function withConfig(text: string | undefined, check: (path: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "feedback-flag-desktop-"));
    try {
        const path = join(dir, "config.json");
        if (text !== undefined) writeFileSync(path, text);
        check(path);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test("@core the desktop shows Feedback only when config.json sets experimental.feedback to true", () => {
    withConfig(JSON.stringify({}), (path) => expect(feedbackFlagIn(path)).toBe(false));
    withConfig(JSON.stringify({ experimental: { feedback: false } }), (path) => expect(feedbackFlagIn(path)).toBe(false));
    withConfig(JSON.stringify({ experimental: { feedback: "yes" } }), (path) => expect(feedbackFlagIn(path)).toBe(false));
    withConfig(JSON.stringify({ experimental: { feedback: true } }), (path) => expect(feedbackFlagIn(path)).toBe(true));
    withConfig(JSON.stringify({ experimental: { feedback: true }, disabled_included_extensions: ["vera.feedback"] }), (path) => expect(feedbackFlagIn(path)).toBe(false));
    withConfig("{ not json", (path) => expect(feedbackFlagIn(path)).toBe(false));
    withConfig(undefined, (path) => expect(feedbackFlagIn(path)).toBe(false));
});

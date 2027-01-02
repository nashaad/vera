import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { configuredTuiClientExtensions } from "../../clients/tui/client-extension-host.ts";

function withHome(check: () => void): void {
    const home = mkdtempSync(join(tmpdir(), "vera-feedback-gate-"));
    const previous = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    try {
        check();
    } finally {
        if (previous === undefined) delete process.env.VERA_HOME; else process.env.VERA_HOME = previous;
        rmSync(home, { recursive: true, force: true });
    }
}

const hasFeedback = (paths: readonly { readonly path: string }[]): boolean =>
    paths.some((entry) => entry.path.endsWith("/feedback"));

test("the terminal loads the feedback client extension only when experimental.feedback is true", () => {
    withHome(() => {
        expect(hasFeedback(configuredTuiClientExtensions([]))).toBe(false);
        expect(hasFeedback(configuredTuiClientExtensions([], [], { feedback: false }))).toBe(false);
        expect(hasFeedback(configuredTuiClientExtensions([], [], { feedback: true }))).toBe(true);
        expect(hasFeedback(configuredTuiClientExtensions(["vera.feedback"], [], { feedback: true }))).toBe(false);
    });
});

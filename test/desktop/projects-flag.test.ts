import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectsFlagIn } from "../../clients/desktop/src/projects-flag.ts";

function withConfig(text: string | undefined, check: (path: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "projects-flag-desktop-"));
    try {
        const path = join(dir, "config.json");
        if (text !== undefined) writeFileSync(path, text);
        check(path);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test("@core the desktop reads the Projects flag from config.json and treats anything else as off", () => {
    withConfig(JSON.stringify({ experimental: { projects: true } }), (path) => expect(projectsFlagIn(path)).toBe(true));
    withConfig(JSON.stringify({ experimental: { projects: false } }), (path) => expect(projectsFlagIn(path)).toBe(false));
    withConfig(JSON.stringify({ experimental: { projects: "true" } }), (path) => expect(projectsFlagIn(path)).toBe(false));
    withConfig(JSON.stringify({ experimental: { outrider_onboarding: true } }), (path) => expect(projectsFlagIn(path)).toBe(false));
    withConfig("{ not json", (path) => expect(projectsFlagIn(path)).toBe(false));
    withConfig(undefined, (path) => expect(projectsFlagIn(path)).toBe(false));
});

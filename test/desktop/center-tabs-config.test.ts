import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { centerTabsIn } from "../../clients/desktop/src/center-tabs-config.ts";

function withConfig(text: string | undefined, check: (path: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "center-tabs-desktop-"));
    try {
        const path = join(dir, "config.json");
        if (text !== undefined) writeFileSync(path, text);
        check(path);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test("@core the desktop reads desktop.centerTabs from config.json and falls back to 4 and 1", () => {
    withConfig(JSON.stringify({ desktop: { centerTabs: { max: 8, projectMax: 3 } } }), (path) => expect(centerTabsIn(path)).toEqual({ max: 8, projectMax: 3 }));
    withConfig(JSON.stringify({ desktop: { centerTabs: { max: 1 } } }), (path) => expect(centerTabsIn(path)).toEqual({ max: 1, projectMax: 1 }));
    withConfig(JSON.stringify({ desktop: { centerTabs: { max: 99, projectMax: "2" } } }), (path) => expect(centerTabsIn(path)).toEqual({ max: 4, projectMax: 1 }));
    withConfig(JSON.stringify({ experimental: { projects: true } }), (path) => expect(centerTabsIn(path)).toEqual({ max: 4, projectMax: 1 }));
    withConfig("null", (path) => expect(centerTabsIn(path)).toEqual({ max: 4, projectMax: 1 }));
    withConfig("{ not json", (path) => expect(centerTabsIn(path)).toEqual({ max: 4, projectMax: 1 }));
    withConfig(undefined, (path) => expect(centerTabsIn(path)).toEqual({ max: 4, projectMax: 1 }));
});

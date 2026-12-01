import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHostArcStore } from "../../src/host/arc-store.ts";

test("opening a non-home database does not create a machine record", async () => {
    const root = mkdtempSync(join(tmpdir(), "arc-path-"));
    const directory = join(root, "other");
    mkdirSync(directory);
    try {
        const store = await openHostArcStore(join(directory, "arc.db"), async () => ({ account: "crow", place: "mbp" }));
        store.close();
        expect(existsSync(join(root, "machine"))).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

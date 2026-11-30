import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { copyHostManifests } from "../../clients/desktop/host-manifests.ts";

test("desktop copies only host manifests and refuses an empty source", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-host-manifests-"));
    try {
        const source = join(root, "source");
        const destination = join(root, "destination");
        mkdirSync(join(source, "crow"), { recursive: true });
        expect(() => copyHostManifests(source, destination)).toThrow("Desktop build found no extension manifests");
        writeFileSync(join(source, "crow", "vera.extension.json"), '{"id":"crow"}');
        writeFileSync(join(source, "crow", "extension.ts"), "export default {};");
        copyHostManifests(source, destination);
        expect(readFileSync(join(destination, "crow", "vera.extension.json"), "utf8")).toBe('{"id":"crow"}');
        expect(existsSync(join(destination, "crow", "extension.ts"))).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

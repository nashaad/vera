import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkBuildPaths } from "../../clients/desktop/check-build-paths.ts";

test("desktop output rejects checkout paths in scripts and HTML", () => {
    const output = mkdtempSync(join(tmpdir(), "vera-desktop-paths-"));
    const checkout = "/crow/checkout";
    try {
        const nested = join(output, "nested");
        mkdirSync(nested);
        for (const extension of ["cjs", "js", "html"]) {
            const file = join(nested, `crow.${extension}`);
            writeFileSync(file, `before ${checkout}/src after`);
            expect(() => checkBuildPaths(output, checkout)).toThrow(join("nested", `crow.${extension}`));
            rmSync(file);
        }
        writeFileSync(join(output, "crow.json"), checkout);
        expect(() => checkBuildPaths(output, checkout)).not.toThrow();
    } finally {
        rmSync(output, { recursive: true, force: true });
    }
});

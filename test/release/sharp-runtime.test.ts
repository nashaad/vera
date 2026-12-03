import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { smokeReleaseImage } from "../../scripts/release-image-smoke.ts";

const sourceRoot = resolve(import.meta.dir, "../..");

test("@core compiled release reads images through every Sharp consumer", async () => {
    expect(await smokeReleaseImage(sourceRoot)).toBe("view_image, attachment, and feedback: PNG 3x2");
}, 30_000);

test("compiled release does not use native Sharp from another installation", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-release-no-sharp-"));
    try {
        mkdirSync(join(root, "node_modules"));
        for (const name of ["src", "config", "extensions", "clients"]) {
            symlinkSync(join(sourceRoot, name), join(root, name), "junction");
        }
        await expect(smokeReleaseImage(root)).rejects.toThrow("sharp");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 30_000);

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { trialPreflight } from "../scripts/dev-desktop-preflight.ts";

describe("dev desktop preflight", () => {
    test("names the page server page and the Electron binary when both are missing", () => {
        const root = mkdtempSync(join(tmpdir(), "preflight-"));
        try {
            const problems = trialPreflight(root, join(root, "no-electron"));
            expect(problems.some((problem) => problem.includes("bun run pack:web"))).toBe(true);
            expect(problems.some((problem) => problem.includes("Electron binary"))).toBe(true);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("passes when the page server page and binary exist", () => {
        const root = mkdtempSync(join(tmpdir(), "preflight-"));
        try {
            mkdirSync(join(root, "dist", "release", "annex"), { recursive: true });
            writeFileSync(join(root, "dist", "release", "annex", "index.html"), "");
            const binary = join(root, "electron");
            writeFileSync(binary, "");
            expect(trialPreflight(root, binary)).toEqual([]);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

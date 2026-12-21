import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pageServerPortPath, savePageServerPort } from "../../src/host/page-server-port.ts";
import { renameOldPagePortFile } from "../../src/page-server/older-releases.ts";

function withHome(run: (home: string, oldPath: string) => void): void {
    const home = mkdtempSync(join(tmpdir(), "vera-port-old-"));
    try {
        mkdirSync(join(home, "runtime"), { recursive: true });
        run(home, join(home, "runtime", "annex.json"));
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

test("the saved port under the old name is renamed to the current name", () => {
    withHome((home, oldPath) => {
        writeFileSync(oldPath, JSON.stringify({ port: 8400 }));
        renameOldPagePortFile(home);
        expect(existsSync(oldPath)).toBe(false);
        expect(JSON.parse(readFileSync(pageServerPortPath(home), "utf8"))).toEqual({ port: 8400 });
    });
});

test("when both port files exist the current one wins and the old one is left alone", () => {
    withHome((home, oldPath) => {
        writeFileSync(oldPath, JSON.stringify({ port: 8400 }));
        savePageServerPort(home, 8401);
        renameOldPagePortFile(home);
        expect(readFileSync(oldPath, "utf8")).toBe(JSON.stringify({ port: 8400 }));
        expect(JSON.parse(readFileSync(pageServerPortPath(home), "utf8"))).toEqual({ port: 8401 });
    });
});

test("when neither port file exists nothing is created", () => {
    withHome((home, oldPath) => {
        renameOldPagePortFile(home);
        expect(existsSync(oldPath)).toBe(false);
        expect(existsSync(pageServerPortPath(home))).toBe(false);
    });
});

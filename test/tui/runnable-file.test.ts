import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { linkToOpen } from "../../clients/tui/runnable-file.ts";

test("@core a clicked link to a program opens its folder and never the program", () => {
    if (process.platform === "win32") return;
    for (const name of ["plunder.command", "Plunder.APP", "plunder.terminal", "plunder.jar"]) {
        expect(linkToOpen(`file:///ship/${name}`, "darwin")).toBe("file:///ship");
    }
    for (const name of ["plunder.exe", "plunder.bat", "plunder.lnk", "plunder.exe.", "plunder.js"]) {
        expect(linkToOpen(`file:///ship/${name}`, "win32")).toBe("file:///ship");
    }
});

test("@core web links and documents open as written", () => {
    if (process.platform === "win32") return;
    for (const url of ["https://ship.example/plunder.exe", "file:///ship/log.html", "file:///ship/map.pdf"]) {
        expect(linkToOpen(url, "darwin")).toBe(url);
        expect(linkToOpen(url, "win32")).toBe(url);
    }
    expect(linkToOpen("file:///ship/helm.js", "darwin")).toBe("file:///ship/helm.js");
});

test("a file with no ending opens only when it is not executable", () => {
    if (process.platform === "win32") return;
    const folder = mkdtempSync(join(tmpdir(), "vera-link-"));
    try {
        const path = join(folder, "crow");
        writeFileSync(path, "#!/bin/sh\n");
        expect(linkToOpen(pathToFileURL(path).href)).toBe(pathToFileURL(path).href);
        chmodSync(path, 0o755);
        expect(linkToOpen(pathToFileURL(path).href)).toBe(pathToFileURL(folder).href);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

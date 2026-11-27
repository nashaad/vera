import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { gcReleases } from "../../src/release/gc.ts";
import { releaseDirectory, releasesDirectory } from "../../src/release/layout.ts";

function fixture(): string {
    const prefix = mkdtempSync(join(tmpdir(), "vera-windows-gc-"));
    for (const [index, name] of ["old", "one", "two", "three"].entries()) {
        const path = releaseDirectory(name, prefix);
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, "content"), name);
        utimesSync(path, index + 1, index + 1);
    }
    return prefix;
}

function locked(): Error {
    return Object.assign(new Error("locked"), { code: "EBUSY" });
}

test("Windows GC retries rename and leaves a locked release intact", () => {
    const prefix = fixture();
    try {
        let attempts = 0;
        const held: string[] = [];
        expect(gcReleases(prefix, {
            platform: "win32",
            renameWindowsRelease: () => { attempts++; throw locked(); },
            onHeld: (reason) => held.push(reason),
        })).toEqual([]);
        expect(attempts).toBe(4);
        expect(readFileSync(join(releaseDirectory("old", prefix), "content"), "utf8")).toBe("old");
        expect(held).toHaveLength(1);
        expect(readdirSync(releasesDirectory(prefix)).some((name) => name.startsWith(".windows-gc-"))).toBe(false);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("Windows GC renames before deletion and retries leftover trash next time", () => {
    const prefix = fixture();
    try {
        let attempts = 0;
        let trash = "";
        expect(gcReleases(prefix, {
            platform: "win32",
            renameWindowsRelease: (from, to) => {
                if (++attempts < 3) throw locked();
                renameSync(from, to);
            },
            removeWindowsRelease: (path) => {
                trash = path;
                expect(basename(path).startsWith(".windows-gc-")).toBe(true);
                expect(existsSync(releaseDirectory("old", prefix))).toBe(false);
                throw locked();
            },
        })).toEqual([]);
        expect(attempts).toBe(3);
        expect(readFileSync(join(trash, "content"), "utf8")).toBe("old");
        expect(gcReleases(prefix, { platform: "win32" })).toEqual([]);
        expect(existsSync(trash)).toBe(false);
        for (const name of ["one", "two", "three"]) expect(existsSync(releaseDirectory(name, prefix))).toBe(true);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("Windows GC excludes trash from release retention and deletes renamed release", () => {
    const prefix = fixture();
    try {
        const trash = join(releasesDirectory(prefix), ".windows-gc-leftover");
        mkdirSync(trash);
        utimesSync(trash, 100, 100);
        expect(gcReleases(prefix, { platform: "win32" })).toEqual(["old"]);
        expect(existsSync(trash)).toBe(false);
        expect(existsSync(releaseDirectory("old", prefix))).toBe(false);
        for (const name of ["one", "two", "three"]) expect(existsSync(releaseDirectory(name, prefix))).toBe(true);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

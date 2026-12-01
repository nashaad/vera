import { afterEach, expect, test } from "bun:test";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyImportSource } from "../src/import-copy.ts";

const directories: string[] = [];
afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function paths(): { source: string; destination: string } {
    const directory = mkdtempSync(join(tmpdir(), "arc-copy-"));
    directories.push(directory);
    const source = join(directory, "source");
    writeFileSync(source, "database");
    return { source, destination: join(directory, "copy") };
}

test("@core source copy includes a present WAL and leaves an absent WAL absent", () => {
    const { source, destination } = paths();
    copyImportSource(source, destination);
    expect(readFileSync(destination, "utf8")).toBe("database");
    expect(existsSync(`${destination}-wal`)).toBe(false);
    writeFileSync(`${source}-wal`, "committed WAL");
    copyImportSource(source, destination);
    expect(readFileSync(`${destination}-wal`, "utf8")).toBe("committed WAL");
});

test("@core source copy refuses database or WAL changes during copying", () => {
    for (const part of ["database", "wal", "new-wal"]) {
        const { source, destination } = paths();
        if (part === "wal") writeFileSync(`${source}-wal`, "before");
        expect(() => copyImportSource(source, destination, (from, to) => {
            copyFileSync(from, to);
            if (from === source) appendFileSync(part === "database" ? source : `${source}-wal`, "changed");
        })).toThrow("Arc source changed during import");
    }
});

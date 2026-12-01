import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { cloneVeraHome } from "../../src/host/home-clone.ts";
import { veraArcDatabasePathIn } from "../../src/profile-paths.ts";

const copyTree = (source: string, destination: string) => cp(source, destination, { recursive: true, verbatimSymlinks: true, errorOnExist: true });

test("@core a new trial gets an independent arc database", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-arc-home-"));
    const sourceHome = join(root, "source");
    const trialHome = join(root, "trial");
    const sourcePath = veraArcDatabasePathIn(sourceHome);
    const trialPath = veraArcDatabasePathIn(trialHome);
    expect(sourcePath).toBe(join(sourceHome, "runtime", "arc.db"));
    mkdirSync(dirname(sourcePath), { recursive: true });
    const source = new Database(sourcePath, { create: true });
    let trial: Database | undefined;

    try {
        source.exec("PRAGMA journal_mode=WAL; CREATE TABLE records (value TEXT); INSERT INTO records VALUES ('source')");
        expect(existsSync(`${sourcePath}-wal`)).toBe(true);
        expect(existsSync(`${sourcePath}-shm`)).toBe(true);

        await cloneVeraHome({ sourceHome, destinationHome: trialHome, copyTree });
        for (const suffix of ["", "-wal", "-shm", "-journal"]) {
            expect(existsSync(`${trialPath}${suffix}`)).toBe(false);
        }
        expect(source.query("SELECT value FROM records").get()).toEqual({ value: "source" });

        trial = new Database(trialPath, { create: true });
        trial.exec("CREATE TABLE records (value TEXT); INSERT INTO records VALUES ('trial')");
        await expect(cloneVeraHome({ sourceHome, destinationHome: trialHome, copyTree })).rejects.toThrow("already exists");
        expect(trial.query("SELECT value FROM records").get()).toEqual({ value: "trial" });
        expect(source.query("SELECT value FROM records").get()).toEqual({ value: "source" });
    } finally {
        trial?.close();
        source.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("a linked runtime cannot redirect clone cleanup to the source", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-arc-runtime-symlink-"));
    const sourceHome = join(root, "source");
    const trialHome = join(root, "trial");
    const external = join(root, "external");
    mkdirSync(sourceHome);
    mkdirSync(external);
    symlinkSync(external, join(sourceHome, "runtime"));
    writeFileSync(join(external, "arc.db"), "keep");
    writeFileSync(join(external, "arc.db-wal"), "keep wal");
    try {
        await expect(cloneVeraHome({ sourceHome, destinationHome: trialHome, copyTree })).rejects.toThrow("runtime cannot be a symbolic link");
        expect(readFileSync(join(external, "arc.db"), "utf8")).toBe("keep");
        expect(readFileSync(join(external, "arc.db-wal"), "utf8")).toBe("keep wal");
        expect(existsSync(trialHome)).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("cloning removes arc SQLite sidecars without touching their source", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-arc-clone-"));
    const sourceHome = join(root, "source");
    const trialHome = join(root, "trial");
    const sourcePath = veraArcDatabasePathIn(sourceHome);
    const trialPath = veraArcDatabasePathIn(trialHome);
    mkdirSync(dirname(sourcePath), { recursive: true });
    const suffixes = ["", "-wal", "-shm", "-journal"];
    for (const suffix of suffixes) writeFileSync(`${sourcePath}${suffix}`, suffix);
    writeFileSync(`${sourcePath}.notes`, "keep");

    try {
        await cloneVeraHome({ sourceHome, destinationHome: trialHome, copyTree });
        for (const suffix of suffixes) {
            expect(existsSync(`${trialPath}${suffix}`)).toBe(false);
            expect(readFileSync(`${sourcePath}${suffix}`, "utf8")).toBe(suffix);
        }
        expect(readFileSync(`${trialPath}.notes`, "utf8")).toBe("keep");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

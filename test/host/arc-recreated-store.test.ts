import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { executeHostArc } from "../../src/host/arc-operations.ts";
import { cloneVeraHome } from "../../src/host/home-clone.ts";
import { veraArcStoreRecordPathIn } from "../../src/profile-paths.ts";

test("missing Arc database with SQLite sidecars starts empty and persists new writes", async () => {
    const home = mkdtempSync(join(tmpdir(), "arc-recreated-"));
    const path = join(home, "runtime", "arc.db");
    const defaults = async () => ({ account: "crow", place: "mbp" });
    const original = await openHostArcStore(path, defaults);
    original.store.createTask({ title: "Old row" });
    const copiedHome = mkdtempSync(join(tmpdir(), "arc-recreated-copy-"));
    const copiedPath = join(copiedHome, "runtime", "arc.db");
    mkdirSync(join(copiedHome, "runtime"), { recursive: true });
    mkdirSync(join(copiedHome, "machine"), { recursive: true });
    copyFileSync(veraArcStoreRecordPathIn(home), veraArcStoreRecordPathIn(copiedHome));
    for (const suffix of ["", "-wal", "-shm"]) {
        copyFileSync(path + suffix, copiedPath + suffix);
    }
    original.close();
    unlinkSync(copiedPath);
    const logs: string[] = [];
    const owner = createHostArcOwner(copiedPath, Promise.resolve(true), p => openHostArcStore(p, defaults, event => logs.push(event.type)));
    const status = await executeHostArc(owner, { type: "arc_status", request_id: "1" }, () => false);
    expect(status?.type).toBe("arc_result");
    if (status?.type !== "arc_result") throw new Error("Expected status");
    const details = status.result as { state: string; reason?: string; recreatedAt: string; recreatedThisRun: boolean };
    if (details.state !== "ready") throw new Error(`Crash-leftover open failed: ${details.reason ?? JSON.stringify(details)}`);
    expect(status.storeRecreated).toBe(true);
    expect(details.recreatedThisRun).toBe(true);
    expect(new Date(details.recreatedAt).toISOString()).toBe(details.recreatedAt);
    const replacement = await owner.get();
    expect(replacement.store.listTasks().items).toHaveLength(0);
    const task = replacement.store.createTask({ title: "New row" });
    owner.close();
    expect(logs.filter(value => value === "arc_store_recreated")).toHaveLength(1);
    const restarted = await openHostArcStore(copiedPath, defaults);
    expect(restarted.store.getTask(task.id)?.title).toBe("New row");
    expect(restarted.recreatedAt).toBe(details.recreatedAt);
    expect(restarted.recreatedThisRun).toBe(false);
    restarted.close();
});

test("missing store is recorded once and reported until restart", async () => {
    const home = mkdtempSync(join(tmpdir(), "arc-record-"));
    const path = join(home, "runtime", "arc.db");
    const defaults = async () => ({ account: "crow", place: "mbp" });
    const logs: string[] = [];
    const open = (p: string) => openHostArcStore(p, defaults, event => logs.push(event.type));
    const first = await open(path);
    expect(first.recreatedThisRun).toBe(false);
    expect(statSync(veraArcStoreRecordPathIn(home)).mode & 0o777).toBe(0o600);
    first.close();
    unlinkSync(path);
    const owner = createHostArcOwner(path, Promise.resolve(true), open);
    const request = { type: "arc_status" as const, request_id: "1" };
    const status = await executeHostArc(owner, request, () => false);
    expect(status?.type).toBe("arc_result");
    if (status?.type !== "arc_result") throw new Error("Expected status");
    expect(status.storeRecreated).toBe(true);
    const result = status.result as { recreatedAt: string; recreatedThisRun: boolean };
    expect(result.recreatedThisRun).toBe(true);
    expect(new Date(result.recreatedAt).toISOString()).toBe(result.recreatedAt);
    const second = await executeHostArc(owner, { type: "arc_list_tasks", request_id: "2" }, () => false);
    expect(second?.type === "arc_result" && second.storeRecreated).toBe(true);
    owner.close();
    const unavailable = await executeHostArc(owner, request, () => false);
    expect(unavailable?.type).toBe("arc_result");
    if (unavailable?.type !== "arc_result") throw new Error("Expected status");
    expect(unavailable.storeRecreated).toBe(true);
    expect(unavailable.result).toMatchObject({ state: "unavailable", recreatedAt: result.recreatedAt, recreatedThisRun: true });
    const restarted = await open(path);
    expect(restarted.recreatedAt).toBe(result.recreatedAt);
    expect(restarted.recreatedThisRun).toBe(false);
    restarted.close();
    expect(logs.filter(value => value === "arc_store_recreated")).toHaveLength(1);
});

test("existing store without record and a cloned home do not warn", async () => {
    const home = mkdtempSync(join(tmpdir(), "arc-existing-"));
    const path = join(home, "runtime", "arc.db");
    const defaults = async () => ({ account: "crow", place: "mbp" });
    const first = await openHostArcStore(path, defaults);
    first.close();
    unlinkSync(veraArcStoreRecordPathIn(home));
    const existing = await openHostArcStore(path, defaults);
    expect(existing.recreatedThisRun).toBe(false);
    existing.close();
    const clonedHome = join(mkdtempSync(join(tmpdir(), "arc-clone-parent-")), "clone");
    await cloneVeraHome({ sourceHome: home, destinationHome: clonedHome, copyTree: async (source, destination) => cpSync(source, destination, { recursive: true }) });
    expect(existsSync(veraArcStoreRecordPathIn(clonedHome))).toBe(false);
    const cloned = await openHostArcStore(join(clonedHome, "runtime", "arc.db"), defaults);
    expect(cloned.recreatedThisRun).toBe(false);
    cloned.close();
});

test("import into a new home does not report a missing store", async () => {
    const home = mkdtempSync(join(tmpdir(), "arc-first-import-"));
    const sourcePath = join(home, "legacy.db");
    const source = new Database(sourcePath);
    source.exec(readFileSync(new URL("../../packages/arc/test/legacy-schema.sql", import.meta.url), "utf8"));
    source.query("INSERT INTO issues (id, title) VALUES (?, ?)").run("legacy-1", "Imported task");
    source.close();

    const logs: string[] = [];
    const path = join(home, "runtime", "arc.db");
    const defaults = async () => ({ account: "crow", place: "mbp" });
    const owner = createHostArcOwner(path, Promise.resolve(true), p => openHostArcStore(p, defaults, event => logs.push(event.type)));
    try {
        const imported = await executeHostArc(owner, { type: "arc_import", request_id: "1", source_path: sourcePath }, () => false);
        expect(imported).toMatchObject({ type: "arc_result", result: { tasks: { imported: 1 } } });
        expect(imported).not.toHaveProperty("storeRecreated");
        const status = await executeHostArc(owner, { type: "arc_status", request_id: "2" }, () => false);
        expect(status).toMatchObject({ type: "arc_result", result: { recreatedAt: null, recreatedThisRun: false } });
        expect(status).not.toHaveProperty("storeRecreated");
        expect(logs).toEqual([]);
    } finally {
        owner.close();
    }
});

test("concurrent opens of an existing store do not warn", async () => {
    const home = mkdtempSync(join(tmpdir(), "arc-concurrent-"));
    const path = join(home, "runtime", "arc.db");
    const defaults = async () => ({ account: "crow", place: "mbp" });
    const [first, second] = await Promise.all([openHostArcStore(path, defaults), openHostArcStore(path, defaults)]);
    expect(first.recreatedThisRun).toBe(false);
    expect(second.recreatedThisRun).toBe(false);
    first.close();
    second.close();
});

test("concurrent owner opens after deletion coalesce one recreation", async () => {
    const home = mkdtempSync(join(tmpdir(), "arc-concurrent-missing-"));
    const path = join(home, "runtime", "arc.db");
    const defaults = async () => ({ account: "crow", place: "mbp" });
    const first = await openHostArcStore(path, defaults);
    first.store.createTask({ title: "Old row" });
    first.close();
    unlinkSync(path);
    const logs: string[] = [];
    let opens = 0;
    const owner = createHostArcOwner(path, Promise.resolve(true), p => {
        opens += 1;
        return openHostArcStore(p, defaults, event => logs.push(event.type));
    });
    const [left, right] = await Promise.all([owner.get(), owner.get()]);
    expect(left).toBe(right);
    expect(opens).toBe(1);
    expect(left.store.listTasks().items).toHaveLength(0);
    expect(left.recreatedThisRun).toBe(true);
    const timestamp = left.recreatedAt;
    expect(timestamp).toBeTruthy();
    expect(logs.filter(value => value === "arc_store_recreated")).toHaveLength(1);
    owner.close();
    const restarted = await openHostArcStore(path, defaults);
    expect(restarted.recreatedAt).toBe(timestamp);
    expect(restarted.recreatedThisRun).toBe(false);
    restarted.close();
});

test("record read or write failures do not block the store", async () => {
    const defaults = async () => ({ account: "crow", place: "mbp" });
    for (const failure of ["read", "write"]) {
        const home = mkdtempSync(join(tmpdir(), "arc-record-error-"));
        const path = join(home, "runtime", "arc.db");
        const record = veraArcStoreRecordPathIn(home);
        mkdirSync(join(home, "machine"), { recursive: true });
        if (failure === "read") mkdirSync(record);
        else chmodSync(join(home, "machine"), 0o500);
        const logs: string[] = [];
        const store = await openHostArcStore(path, defaults, event => logs.push(event.type));
        expect(store.recreatedThisRun).toBe(false);
        expect(logs).toEqual(["arc_store_record_failed"]);
        store.close();
        chmodSync(join(home, "machine"), 0o700);
    }
});

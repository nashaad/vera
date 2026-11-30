import { statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { readArcStoreRecord, writeArcStoreRecord } from "./arc-store-record.ts";
import type { ArcStore } from "../../packages/arc/src/index.ts";
import type { ArcDefaults } from "./arc-defaults.ts";
import type { HostArcStore } from "./arc-lifecycle.ts";

interface FileIdentity {
    readonly device: number;
    readonly inode: number;
}

export interface HostArcDatabase extends HostArcStore {
    readonly store: ArcStore;
    readonly path: string;
    setPlace(place: string): void;
}

function fileIdentity(path: string): FileIdentity | undefined {
    try {
        const stat = statSync(path);
        if (!stat.isFile()) return undefined;
        return { device: stat.dev, inode: stat.ino };
    } catch {
        return undefined;
    }
}

function sameFile(left: FileIdentity | undefined, right: FileIdentity | undefined): boolean {
    return left !== undefined && right !== undefined && left.device === right.device && left.inode === right.inode;
}

function wrapHostStore(path: string, identity: ArcDefaults, store: ArcStore, before: FileIdentity | undefined, recreatedAt: string | null = null, recreatedThisRun = false): HostArcDatabase {
    const current = fileIdentity(path);
    if (current === undefined || (before !== undefined && !sameFile(before, current))) {
        store.close();
        throw new Error("Arc store file changed while opening");
    }
    let place = identity.place;
    return {
        account: identity.account,
        get place() { return place; },
        path,
        recreatedAt,
        recreatedThisRun,
        store,
        setPlace(name) {
            store.setPlace(name);
            place = name;
        },
        close() { store.close(); },
    };
}

export async function openHostArcStore(
    path: string,
    readDefaults: () => Promise<ArcDefaults> = async () => (await import("./arc-defaults.ts")).readArcDefaults(),
    log: (event: { type: string; message?: string }) => void = () => {},
): Promise<HostArcDatabase> {
    const { openArcStore, readArcStoreIdentity } = await import("../../packages/arc/src/index.ts");
    if (basename(dirname(path)) !== "runtime" || basename(path) !== "arc.db") {
        const before = fileIdentity(path);
        const saved = readArcStoreIdentity(path);
        const identity = saved ?? await readDefaults();
        const store = openArcStore({ path, ...identity });
        return wrapHostStore(path, identity, store, before);
    }
    const home = dirname(dirname(path));
    let record: ReturnType<typeof readArcStoreRecord> = null;
    let recordReadable = true;
    let loggedFailure = false;
    const reportFailure = (error: unknown): void => {
        if (loggedFailure) return;
        loggedFailure = true;
        try { log({ type: "arc_store_record_failed", message: String(error).slice(0, 1024) }); } catch {}
    };
    try {
        record = readArcStoreRecord(home);
    } catch (error) {
        recordReadable = false;
        reportFailure(error);
    }
    const before = fileIdentity(path);
    const saved = readArcStoreIdentity(path);
    const identity = saved ?? await readDefaults();
    const store = openArcStore({ path, ...identity });
    const recreatedThisRun = before === undefined && record !== null;
    const recreatedAt = recreatedThisRun ? new Date().toISOString() : record?.recreatedAt ?? null;
    const handle = wrapHostStore(path, identity, store, before, recreatedAt, recreatedThisRun);
    if (recordReadable && (record === null || recreatedThisRun)) {
        try {
            writeArcStoreRecord(home, { recreatedAt });
        } catch (error) {
            reportFailure(error);
        }
    }
    if (recreatedThisRun) {
        try { log({ type: "arc_store_recreated", message: recreatedAt ?? undefined }); } catch {}
    }
    return handle;
}

import { statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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

function wrapHostStore(path: string, store: ArcStore, before: FileIdentity | undefined, recreatedAt: string | null = null, recreatedThisRun = false): HostArcDatabase {
    const current = fileIdentity(path);
    if (current === undefined || (before !== undefined && !sameFile(before, current))) {
        store.close();
        throw new Error("Arc store file changed while opening");
    }
    return {
        get account() { return store.identity().account; },
        get place() { return store.identity().place; },
        path,
        recreatedAt,
        recreatedThisRun,
        store,
        setPlace(name) { store.setPlace(name); },
        close() { store.close(); },
    };
}

// Image cleanup never stops the store from opening.
function maintainImagesAtOpen(
    store: ArcStore,
    directory: string,
    maintain: (store: ArcStore, directory: string) => void,
    log: (event: { type: string; message?: string }) => void,
): void {
    try {
        maintain(store, directory);
    } catch (error) {
        try { log({ type: "arc_image_maintenance_failed", message: String(error).slice(0, 1024) }); } catch {}
    }
}

export async function openHostArcStore(
    path: string,
    readDefaults: () => Promise<ArcDefaults> = async () => (await import("./arc-defaults.ts")).readArcDefaults(),
    log: (event: { type: string; message?: string }) => void = () => {},
): Promise<HostArcDatabase> {
    const { ARC_IMAGE_DIRECTORY, maintainArcImagesAtOpen, openArcStore, readArcStoreIdentity } = await import("../../packages/arc/src/index.ts");
    if (basename(dirname(path)) !== "runtime" || basename(path) !== "arc.db") {
        const before = fileIdentity(path);
        const saved = readArcStoreIdentity(path);
        const identity = saved ?? await readDefaults();
        const store = openArcStore({ path, ...identity });
        maintainImagesAtOpen(store, join(dirname(path), ARC_IMAGE_DIRECTORY), maintainArcImagesAtOpen, log);
        return wrapHostStore(path, store, before);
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
    maintainImagesAtOpen(store, join(dirname(path), ARC_IMAGE_DIRECTORY), maintainArcImagesAtOpen, log);
    const recreatedThisRun = before === undefined && record !== null;
    const recreatedAt = recreatedThisRun ? new Date().toISOString() : record?.recreatedAt ?? null;
    const handle = wrapHostStore(path, store, before, recreatedAt, recreatedThisRun);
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

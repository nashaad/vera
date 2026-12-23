import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ArcStoreError } from "./errors.ts";
import { DEFAULT_PROJECT_NAME } from "./default-project.ts";
import { validateShortName } from "./ids.ts";
import type { Context } from "./internal.ts";

export function readArcStoreIdentity(path: string): { account: string; place: string } | null {
    if (typeof path !== "string" || !path || path === ":memory:") throw new ArcStoreError("invalid_request", "Invalid Arc store path");
    try {
        if (statSync(path).isDirectory()) throw new Error("arc.db is a folder, not an Arc store.");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
    }
    if (hasArcWal(path)) return probeIdentity(path, false);
    let identity: { account: string; place: string };
    try {
        identity = probeIdentity(path, true);
    } catch (error) {
        if (hasArcWal(path)) return probeIdentity(path, false);
        throw error;
    }
    return hasArcWal(path) ? probeIdentity(path, false) : identity;
}

// A WAL-mode database cannot be opened with immutable=1 once its -wal file is
// gone; SQLite answers SQLITE_CANTOPEN. A normal read-only connection is fine,
// so the probe falls back to one.
function openForProbe(path: string, source: string, immutable: boolean): Database {
    try {
        return new Database(source, { readonly: true });
    } catch (error) {
        if (!immutable) throw error;
        return new Database(path, { readonly: true });
    }
}

function hasArcWal(path: string): boolean {
    return existsSync(`${path}-wal`);
}

function probeIdentity(path: string, immutable: boolean): { account: string; place: string } {
    const source = immutable ? `${pathToFileURL(path).href}?immutable=1` : path;
    const db = openForProbe(path, source, immutable);
    try {
        const table = db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get();
        if (!table) throw new Error("arc.db is not an Arc store.");
        const identity = db.query<{ account: string; place: string }, []>("SELECT account, place FROM meta WHERE id = 1").get();
        if (!identity) throw new Error("arc.db is not an Arc store.");
        validateShortName(identity.account, "account");
        validateShortName(identity.place, "place");
        return identity;
    } catch (error) {
        if (error instanceof ArcStoreError || (error instanceof Error && "code" in error
            && (error.code === "SQLITE_NOTADB" || error.code === "SQLITE_CORRUPT" || error.code === "SQLITE_ERROR"))) {
            throw new Error("arc.db is not an Arc store.");
        }
        throw error;
    } finally {
        db.close();
    }
}

export function setPlace(context: Context, place: string): void {
    validateShortName(place, "place");
    const { db } = context;
    db.transaction(() => {
        const identity = db.query<{ account: string; place: string }, []>("SELECT account, place FROM meta WHERE id = 1").get();
        if (!identity || identity.account !== context.account || identity.place !== context.place) {
            throw new ArcStoreError("conflict", "Arc store identity changed");
        }
        if (db.query("SELECT 1 FROM tasks UNION ALL SELECT 1 FROM projects WHERE name != ? UNION ALL SELECT 1 FROM epics UNION ALL SELECT 1 FROM aliases LIMIT 1").get(DEFAULT_PROJECT_NAME)) {
            throw new ArcStoreError("conflict", "Arc store has records or aliases");
        }
        if (place === context.place) return;
        const counter = db.query("UPDATE counters SET place = ? WHERE place = ?").run(place, context.place);
        if (counter.changes !== 1) throw new ArcStoreError("not_found", "Arc store counter is missing");
        db.query("UPDATE projects SET place = ? WHERE place = ? AND name = ?").run(place, context.place, DEFAULT_PROJECT_NAME);
        db.query("UPDATE meta SET place = ? WHERE id = 1").run(place);
    }).immediate();
    context.place = place;
}

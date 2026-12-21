import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
    selectedVeraHome,
    veraRuntimeDirectoryIn,
} from "../profile-paths.ts";
import { backupSqliteDatabase } from "./sqlite-backup.ts";
import { createProcessObservationTable, ProcessObservationStore } from "./process-observations.ts";
import { createRunningCommandsTable, RunningCommandStore } from "./running-commands.ts";

export const INBOX_SCHEMA_VERSION = 6;

export interface ConsumerId {
    readonly nodeId: string;
    readonly label: string;
}

export interface InboxEntryInput {
    readonly source: string;
    readonly kind: string;
    readonly actor?: string | null;
    readonly session?: string | null;
    readonly address?: string | null;
    readonly payload: string;
    readonly ts?: string;
}

export interface InboxEntry {
    readonly seq: number;
    readonly source: string;
    readonly kind: string;
    readonly actor: string | null;
    readonly session: string | null;
    readonly address: string | null;
    readonly payload: string;
    readonly ts: string;
}

export interface InboxReadOptions {
    readonly limit: number;
    // Skips entries up to this seq on top of the consumer offset, so a caller can page past a full window.
    readonly afterSeq?: number;
    readonly addresses?: readonly string[];
    readonly excludeOrigin?: {
        readonly actor: string | null;
        readonly session: string | null;
    };
    readonly excludeKinds?: readonly string[];
}

export interface InboxUnreadStats {
    readonly count: number;
    readonly oldestTs: string | null;
    readonly newestSeq: number | null;
}

export interface InboxAcknowledgement {
    readonly offset: number;
}

interface EntryRow {
    seq: number;
    source: string;
    kind: string;
    actor: string | null;
    session: string | null;
    address: string | null;
    payload: string;
    ts: string;
}

export class Inbox {
    private readonly database: Database;
    readonly processObservations: ProcessObservationStore;
    readonly runningCommands: RunningCommandStore;

    private constructor(database: Database, readOnly = false) {
        this.database = database;
        this.processObservations = new ProcessObservationStore(database);
        this.runningCommands = new RunningCommandStore(database);
        if (readOnly) {
            this.database.exec("PRAGMA busy_timeout = 5000");
            return;
        }
        this.database.exec("PRAGMA journal_mode = WAL");
        this.database.exec("PRAGMA foreign_keys = ON");
        this.database.exec("PRAGMA busy_timeout = 5000");
        migrate(this.database);
    }

    static open(path: string): Inbox {
        if (path !== ":memory:") {
            mkdirSync(dirname(path), { recursive: true });
        }
        return new Inbox(new Database(path, { create: true }));
    }

    static openReadOnly(path: string): Inbox {
        return new Inbox(new Database(path, { readonly: true }), true);
    }

    close(): void {
        this.database.close();
    }

    backupTo(destinationPath: string): void {
        backupSqliteDatabase(this.database, destinationPath);
    }

    append(entry: InboxEntryInput): InboxEntry {
        const ts = entry.ts ?? new Date().toISOString();
        const row = this.database
            .query<EntryRow, [string, string, string | null, string | null, string | null, string, string]>(
                `INSERT INTO entries (source, kind, actor, session, address, payload, ts)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 RETURNING seq, source, kind, actor, session, address, payload, ts`,
            )
            .get(
                entry.source,
                entry.kind,
                entry.actor ?? null,
                entry.session ?? null,
                entry.address ?? null,
                entry.payload,
                ts,
            );
        if (row === null) {
            throw new Error("inbox append returned no row");
        }
        return row;
    }

    appendOnce(
        source: string,
        key: string,
        entry: InboxEntryInput,
    ): { readonly entry: InboxEntry; readonly created: boolean } {
        return this.appendProducerEntry(source, key, entry, false);
    }

    appendOnceAdmitted(
        source: string,
        key: string,
        entry: InboxEntryInput,
    ): { readonly entry: InboxEntry; readonly created: boolean } {
        if (typeof entry.address !== "string" || entry.address.length === 0) {
            throw new Error("admitted inbox entry requires an address");
        }
        return this.appendProducerEntry(source, key, entry, true);
    }

    producerEntry(source: string, key: string): InboxEntry | undefined {
        const row = this.database.query<{ seq: number }, [string, string]>(
            "SELECT seq FROM producer_entries WHERE producer_source = ? AND producer_key = ?",
        ).get(source, key);
        return row === null ? undefined : this.entry(row.seq);
    }

    isDurablyAdmitted(seq: number): boolean {
        return this.database.query<{ seq: number }, [number]>(
            "SELECT seq FROM admitted_entries WHERE seq = ?",
        ).get(seq) !== null;
    }

    private appendProducerEntry(
        source: string,
        key: string,
        entry: InboxEntryInput,
        admitted: boolean,
    ): { readonly entry: InboxEntry; readonly created: boolean } {
        if (source.length === 0 || key.length === 0) {
            throw new Error("inbox producer source and key cannot be empty");
        }
        return this.database.transaction(() => {
            const existing = this.database.query<{ seq: number }, [string, string]>(
                `SELECT seq FROM producer_entries
                 WHERE producer_source = ? AND producer_key = ?`,
            ).get(source, key);
            if (existing !== null) {
                const stored = this.entry(existing.seq);
                if (stored === undefined) {
                    throw new Error("inbox producer key points to a missing entry");
                }
                if (admitted && (!this.isDurablyAdmitted(stored.seq)
                    || stored.address !== entry.address || stored.source !== entry.source
                    || stored.kind !== entry.kind)) {
                    throw new Error("inbox producer key does not match the admitted entry");
                }
                return { entry: stored, created: false } as const;
            }
            const stored = this.append(entry);
            this.database.query<null, [string, string, number]>(
                `INSERT INTO producer_entries (
                    producer_source, producer_key, seq
                 ) VALUES (?, ?, ?)`,
            ).run(source, key, stored.seq);
            if (admitted) {
                this.database.query<null, [number]>(
                    "INSERT INTO admitted_entries (seq) VALUES (?)",
                ).run(stored.seq);
            }
            return { entry: stored, created: true } as const;
        })();
    }

    appendAll(entries: readonly InboxEntryInput[]): InboxEntry[] {
        const run = this.database.transaction((batch: readonly InboxEntryInput[]) =>
            batch.map((entry) => this.append(entry)),
        );
        return run(entries);
    }

    entry(seq: number): InboxEntry | undefined {
        return this.database
            .query<EntryRow, [number]>(
                `SELECT seq, source, kind, actor, session, address, payload, ts
                 FROM entries WHERE seq = ?`,
            )
            .get(seq) ?? undefined;
    }

    tail(): number {
        const row = this.database
            .query<{ seq: number | null }, []>("SELECT MAX(seq) AS seq FROM entries")
            .get();
        return row?.seq ?? 0;
    }

    registerConsumer(consumer: ConsumerId, initialOffset?: number): number {
        const tail = this.tail();
        if (initialOffset !== undefined && (!Number.isSafeInteger(initialOffset) || initialOffset < 0)) {
            throw new Error("inbox initial offset must be a nonnegative integer");
        }
        const start = initialOffset === undefined ? tail : Math.min(initialOffset, tail);
        this.database
            .query<null, [string, string, number, string]>(
                `INSERT INTO consumer_offsets (node_id, label, seq, updated_at)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT (node_id, label) DO NOTHING`,
            )
            .run(consumer.nodeId, consumer.label, start, new Date().toISOString());
        return this.offsetOf(consumer) ?? start;
    }

    offsetOf(consumer: ConsumerId): number | null {
        const row = this.database
            .query<{ seq: number }, [string, string]>(
                "SELECT seq FROM consumer_offsets WHERE node_id = ? AND label = ?",
            )
            .get(consumer.nodeId, consumer.label);
        return row?.seq ?? null;
    }

    listConsumers(): { consumer: ConsumerId; seq: number; updatedAt: string }[] {
        return this.database
            .query<{ node_id: string; label: string; seq: number; updated_at: string }, []>(
                "SELECT node_id, label, seq, updated_at FROM consumer_offsets ORDER BY node_id, label",
            )
            .all()
            .map((row) => ({
                consumer: { nodeId: row.node_id, label: row.label },
                seq: row.seq,
                updatedAt: row.updated_at,
            }));
    }

    read(consumer: ConsumerId, options: InboxReadOptions): InboxEntry[] {
        const after = this.offsetOf(consumer);
        if (after === null) {
            throw new Error(
                `unknown inbox consumer ${consumer.nodeId}/${consumer.label}`,
            );
        }
        return this.readAfter(after, options);
    }

    readAfter(after: number, options: InboxReadOptions): InboxEntry[] {
        const { sql, parameters } = orderedReadQuery(after, options);
        return this.database
            .query<EntryRow, (string | number | null)[]>(sql)
            .all(...parameters);
    }

    unreadStats(consumer: ConsumerId, options: InboxReadOptions): InboxUnreadStats {
        const after = this.offsetOf(consumer);
        if (after === null) {
            throw new Error(
                `unknown inbox consumer ${consumer.nodeId}/${consumer.label}`,
            );
        }
        return this.unreadStatsAfter(after, options);
    }

    unreadStatsAfter(after: number, options: InboxReadOptions): InboxUnreadStats {
        const { clauses, parameters } = readPredicate(after, options);
        const row = this.database
            .query<
                { count: number; oldest_ts: string | null; newest_seq: number | null },
                (string | number | null)[]
            >(
                `SELECT COUNT(*) AS count, MIN(ts) AS oldest_ts, MAX(seq) AS newest_seq
                 FROM entries
                 WHERE ${clauses.join(" AND ")}`,
            )
            .get(...parameters);
        return {
            count: row?.count ?? 0,
            oldestTs: row?.oldest_ts ?? null,
            newestSeq: row?.newest_seq ?? null,
        };
    }

    watchCursor(watchId: string): string | null {
        const row = this.database
            .query<{ cursor: string }, [string]>(
                "SELECT cursor FROM watch_cursors WHERE watch_id = ?",
            )
            .get(watchId);
        return row?.cursor ?? null;
    }

    setWatchCursor(watchId: string, cursor: string): void {
        this.database
            .query<null, [string, string, string]>(
                `INSERT INTO watch_cursors (watch_id, cursor, updated_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT (watch_id) DO UPDATE
                 SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
            )
            .run(watchId, cursor, new Date().toISOString());
    }

    listWatchCursors(): { watchId: string; cursor: string; updatedAt: string }[] {
        return this.database
            .query<{ watch_id: string; cursor: string; updated_at: string }, []>(
                "SELECT watch_id, cursor, updated_at FROM watch_cursors ORDER BY watch_id",
            )
            .all()
            .map((row) => ({
                watchId: row.watch_id,
                cursor: row.cursor,
                updatedAt: row.updated_at,
            }));
    }

    advance(consumer: ConsumerId, seq: number): number {
        if (this.offsetOf(consumer) === null) {
            throw new Error(
                `unknown inbox consumer ${consumer.nodeId}/${consumer.label}`,
            );
        }
        this.database
            .query<null, [number, string, string, string]>(
                `UPDATE consumer_offsets
                 SET seq = MAX(seq, ?), updated_at = ?
                 WHERE node_id = ? AND label = ?`,
            )
            .run(seq, new Date().toISOString(), consumer.nodeId, consumer.label);
        return this.offsetOf(consumer) ?? seq;
    }

    acknowledge(consumer: ConsumerId, throughSeq: number): InboxAcknowledgement {
        if (!Number.isSafeInteger(throughSeq) || throughSeq <= 0) {
            throw new Error("inbox acknowledgement seq must be positive");
        }
        const run = this.database.transaction((): InboxAcknowledgement => {
            const before = this.offsetOf(consumer);
            if (before === null) {
                throw new Error(
                    `unknown inbox consumer ${consumer.nodeId}/${consumer.label}`,
                );
            }
            if (before >= throughSeq) return { offset: before };
            if (this.entry(throughSeq) === undefined) {
                throw new Error(`unknown inbox entry ${throughSeq}`);
            }
            this.database
                .query<null, [number, string, string, string]>(
                    `UPDATE consumer_offsets
                     SET seq = ?, updated_at = ?
                     WHERE node_id = ? AND label = ?`,
                )
                .run(
                    throughSeq,
                    new Date().toISOString(),
                    consumer.nodeId,
                    consumer.label,
                );
            return { offset: throughSeq };
        });
        return run();
    }
}

export function orderedReadQuery(
    after: number,
    options: InboxReadOptions,
): { sql: string; parameters: (string | number | null)[] } {
    // One index arm per address, merged in seq order: an IN list or an OR would scan seq or sort a union.
    const filters = readFilters(after, options);
    const addressArms: { clause: string | null; parameters: string[] }[] =
        options.addresses === undefined
            ? [{ clause: null, parameters: [] }]
            : [
                { clause: "address IS NULL", parameters: [] },
                ...[...new Set(options.addresses)].map((address) => ({
                    clause: "address = ?",
                    parameters: [address],
                })),
            ];
    const parameters: (string | number | null)[] = [];
    const selects = addressArms.map((arm) => {
        const clauses = arm.clause === null ? filters.clauses : [arm.clause, ...filters.clauses];
        parameters.push(...arm.parameters, ...filters.parameters);
        return `SELECT seq, source, kind, actor, session, address, payload, ts
                FROM entries
                WHERE ${clauses.join(" AND ")}`;
    });
    parameters.push(Math.max(0, options.limit));
    return { sql: `${selects.join("\nUNION ALL\n")}\nORDER BY seq\nLIMIT ?`, parameters };
}

function readFilters(
    after: number,
    options: InboxReadOptions,
): { clauses: string[]; parameters: (string | number | null)[] } {
    const clauses = ["seq > ?"];
    const parameters: (string | number | null)[] = [Math.max(after, options.afterSeq ?? 0)];
    if (options.excludeOrigin !== undefined) {
        clauses.push("NOT (actor IS ? AND session IS ?)");
        parameters.push(options.excludeOrigin.actor, options.excludeOrigin.session);
    }
    if (options.excludeKinds !== undefined && options.excludeKinds.length > 0) {
        clauses.push(
            `kind NOT IN (${options.excludeKinds.map(() => "?").join(", ")})`,
        );
        parameters.push(...options.excludeKinds);
    }
    return { clauses, parameters };
}

function readPredicate(
    after: number,
    options: InboxReadOptions,
): { clauses: string[]; parameters: (string | number | null)[] } {
    const { clauses, parameters } = readFilters(after, options);
    if (options.addresses !== undefined) {
        clauses.push(
            options.addresses.length === 0
                ? "address IS NULL"
                : `(address IS NULL OR address IN (${options.addresses.map(() => "?").join(", ")}))`,
        );
        parameters.push(...options.addresses);
    }
    return { clauses, parameters };
}

export function defaultInboxPath(home?: string): string {
    return join(veraRuntimeDirectoryIn(selectedVeraHome(home)), "inbox.db");
}

function migrate(database: Database): void {
    let version = storedVersion(database);
    for (const [index, step] of MIGRATIONS.entries()) {
        const target = index + 1;
        if (version >= target) {
            continue;
        }
        step(database);
        database.exec(`PRAGMA user_version = ${target}`);
        version = target;
    }
}

function storedVersion(database: Database): number {
    const row = database
        .query<{ user_version: number }, []>("PRAGMA user_version")
        .get();
    return row?.user_version ?? 0;
}

type Migration = (database: Database) => void;

const MIGRATIONS: readonly Migration[] = [
    (database) => {
        database.exec(`
        CREATE TABLE IF NOT EXISTS entries (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            source TEXT NOT NULL,
            kind TEXT NOT NULL,
            actor TEXT,
            session TEXT,
            address TEXT,
            payload TEXT NOT NULL,
            ts TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS entries_address ON entries (address, seq);

        CREATE TABLE IF NOT EXISTS watch_cursors (
            watch_id TEXT PRIMARY KEY,
            cursor TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS consumer_offsets (
            node_id TEXT NOT NULL,
            label TEXT NOT NULL,
            seq INTEGER NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (node_id, label)
        );
    `);
    },
    (database) => {
        database.exec(`
        CREATE TABLE IF NOT EXISTS watch_cursors (
            watch_id TEXT PRIMARY KEY,
            cursor TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
    `);
    },
    (database) => {
        database.exec(`
        CREATE TABLE IF NOT EXISTS producer_entries (
            producer_source TEXT NOT NULL,
            producer_key TEXT NOT NULL,
            seq INTEGER NOT NULL REFERENCES entries(seq),
            PRIMARY KEY (producer_source, producer_key)
        );
    `);
    },
    (database) => {
        database.exec(`
        CREATE TABLE IF NOT EXISTS admitted_entries (
            seq INTEGER PRIMARY KEY REFERENCES entries(seq)
        );
    `);
        createProcessObservationTable(database);
    },
    (database) => {
        const columns = new Set(database.query<{ name: string }, []>("PRAGMA table_info(process_observations)").all().map((column) => column.name));
        if (!columns.has("windows_created_at")) database.exec("ALTER TABLE process_observations ADD COLUMN windows_created_at TEXT");
        if (!columns.has("cleanup_warning")) database.exec("ALTER TABLE process_observations ADD COLUMN cleanup_warning TEXT");
    },
    (database) => {
        createRunningCommandsTable(database);
    },
];

import { ArcStoreError } from "./errors.ts";
import { arcUnavailableError } from "./sqlite-errors.ts";
import type { Context } from "./internal.ts";
import type { ArcOperationError } from "./operations.ts";

export interface ArcIdempotentWriteOptions {
    key: string;
    subject: string;
    requestHash: string;
}

interface LedgerMeta {
    watermark: number;
    record_count: number;
    encoded_bytes: number;
}

interface LedgerEntry {
    request_hash: string;
    response_json: string;
}

interface EncodedResult {
    json: string;
    size: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 60 * 1000;
const RETENTION_EXTRA_MS = 2 * 60 * 1000;
const MAX_RECORDS = 10_000;
const MAX_LEDGER_BYTES = 32 * 1024 * 1024;
const MAX_RESULT_BYTES = 4 * 1024 * 1024 - 1026;
const PRUNE_BATCH = 128;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

class RollbackResult extends Error {
    constructor(readonly result: ArcOperationError) {
        super(result.message);
    }
}

function unavailable(): ArcOperationError {
    return { code: "unavailable", message: "Arc operation failed" };
}

function errorResult(value: unknown): ArcOperationError | null {
    if (value === null || typeof value !== "object" || !("code" in value) || !("message" in value)) return null;
    const { code, message } = value;
    if (typeof message !== "string") return null;
    if (code === "invalid_request" || code === "not_found" || code === "conflict" || code === "too_large" || code === "unavailable") {
        return { code, message };
    }
    return null;
}

function encodeResult(result: unknown, options: ArcIdempotentWriteOptions): EncodedResult {
    const json = JSON.stringify(result);
    if (typeof json !== "string") throw new Error("Invalid Arc operation result");
    const resultBytes = Buffer.byteLength(json, "utf8");
    if (resultBytes > MAX_RESULT_BYTES) {
        throw new RollbackResult({ code: "too_large", message: "Arc operation result is too large" });
    }
    const size = resultBytes + Buffer.byteLength(options.subject, "utf8")
        + Buffer.byteLength(options.key, "utf8") + Buffer.byteLength(options.requestHash, "utf8") + 8;
    return { json, size };
}

export function validIdempotencyIdentity(key: unknown, subject: unknown): boolean {
    return typeof key === "string" && UUID_V7.test(key.toLowerCase())
        && typeof subject === "string" && subject.trim().length > 0 && !subject.includes("\0")
        && Buffer.byteLength(subject, "utf8") <= 256;
}

export function runIdempotentWrite(context: Context, options: ArcIdempotentWriteOptions, execute: () => unknown): unknown {
    if (!options || !validIdempotencyIdentity(options.key, options.subject)
        || typeof options.requestHash !== "string" || !/^[0-9a-f]{64}$/.test(options.requestHash)) {
        return { code: "invalid_request", message: "Invalid idempotency options" } satisfies ArcOperationError;
    }
    const key = options.key.toLowerCase();
    const normalized = { ...options, key };
    const issuedAt = Number.parseInt(key.slice(0, 8) + key.slice(9, 13), 16);
    const now = Date.now();
    if (!Number.isSafeInteger(now) || now < 0) return unavailable();
    try {
        return context.db.transaction(() => {
            const initial = context.db.query<LedgerMeta, []>(
                "SELECT watermark, record_count, encoded_bytes FROM idempotency_meta WHERE id = 1",
            ).get();
            if (!initial) throw new ArcStoreError("conflict", "Arc idempotency metadata is missing");
            const watermark = Math.max(initial.watermark, now);
            context.db.query("UPDATE idempotency_meta SET watermark = ? WHERE id = 1").run(watermark);
            if (issuedAt > watermark + FUTURE_SKEW_MS) {
                return { code: "invalid_request", message: "Idempotency key timestamp is in the future" } satisfies ArcOperationError;
            }
            if (issuedAt + DAY_MS <= watermark) {
                return { code: "conflict", message: "Idempotency key has expired" } satisfies ArcOperationError;
            }
            context.db.query(
                `DELETE FROM idempotent_writes WHERE id IN (
                    SELECT id FROM idempotent_writes WHERE expires_at <= ? ORDER BY expires_at, id LIMIT ?
                )`,
            ).run(watermark, PRUNE_BATCH);
            const previous = context.db.query<LedgerEntry, [string, string]>(
                "SELECT request_hash, response_json FROM idempotent_writes WHERE subject = ? AND key = ?",
            ).get(normalized.subject, normalized.key);
            if (previous) {
                if (previous.request_hash !== normalized.requestHash) {
                    return { code: "conflict", message: "Idempotency key was used with different input" } satisfies ArcOperationError;
                }
                return JSON.parse(previous.response_json) as unknown;
            }
            const meta = context.db.query<LedgerMeta, []>(
                "SELECT watermark, record_count, encoded_bytes FROM idempotency_meta WHERE id = 1",
            ).get();
            if (!meta) throw new ArcStoreError("conflict", "Arc idempotency metadata is missing");
            if (meta.record_count >= MAX_RECORDS || meta.encoded_bytes >= MAX_LEDGER_BYTES) return unavailable();

            let encoded: EncodedResult;
            try {
                encoded = context.db.transaction(() => {
                    const result = execute();
                    const operationError = errorResult(result);
                    if (operationError) throw new RollbackResult(operationError);
                    const value = encodeResult(result, normalized);
                    if (meta.encoded_bytes + value.size > MAX_LEDGER_BYTES) throw new RollbackResult(unavailable());
                    return value;
                }).immediate();
            } catch (error) {
                if (!(error instanceof RollbackResult)) throw error;
                if (error.result.code === "unavailable") return error.result;
                try {
                    encoded = encodeResult(error.result, normalized);
                } catch (encodingError) {
                    if (!(encodingError instanceof RollbackResult)) throw encodingError;
                    encoded = encodeResult(encodingError.result, normalized);
                }
                if (meta.encoded_bytes + encoded.size > MAX_LEDGER_BYTES) return unavailable();
            }
            context.db.query(
                `INSERT INTO idempotent_writes (subject, key, request_hash, response_json, record_size, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?)`,
            ).run(normalized.subject, normalized.key, normalized.requestHash, encoded.json, encoded.size, issuedAt + DAY_MS + RETENTION_EXTRA_MS);
            return JSON.parse(encoded.json) as unknown;
        }).immediate();
    } catch (error) {
        return arcUnavailableError(error);
    }
}

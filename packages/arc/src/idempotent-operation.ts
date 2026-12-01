import { createHash } from "node:crypto";
import { WRITE_NAMES } from "./idempotent-names.ts";
import { arcUnavailableError } from "./sqlite-errors.ts";
import { runIdempotentWrite, validIdempotencyIdentity } from "./idempotency-store.ts";
import type { Context } from "./internal.ts";
import { runArcOperation } from "./operations.ts";
import type { ArcOperationError, ArcOperationParams, ArcOperationPorts, ArcOperationResult, ArcOperationResults } from "./operations.ts";
import type { ArcStore } from "./types.ts";

const MAX_PARAMS_BYTES = 2 * 1024 * 1024;
const MAX_NODES = 50_000;
const MAX_DEPTH = 32;
const STRING_CHUNK = 8192;

export type ArcIdempotentOperationName = typeof WRITE_NAMES[number];
export type ArcIdempotentOperationResult = ArcOperationResults[ArcIdempotentOperationName] | ArcOperationError;

export interface ArcIdempotencyOptions {
    key: string;
    subject: string;
    callerInput?: unknown;
}

interface ArrayFrame {
    kind: "array";
    value: unknown[];
    index: number;
}

interface ObjectFrame {
    kind: "object";
    value: Record<string, unknown>;
    keys: string[];
    index: number;
}

type Frame = ArrayFrame | ObjectFrame;

interface CanonicalParams {
    hash: string;
    params: unknown;
    tooLarge: boolean;
}

function exceedsStructuralLimits(root: unknown): boolean {
    let nodes = 0;
    const frames: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
    while (frames.length) {
        const { value, depth } = frames.pop()!;
        if (++nodes > MAX_NODES || depth > MAX_DEPTH) return true;
        if (value === null || typeof value !== "object") continue;
        if (Array.isArray(value) && value.length > MAX_NODES - nodes - frames.length) return true;
        const keys = Reflect.ownKeys(value);
        if (keys.length > MAX_NODES - nodes - frames.length + (Array.isArray(value) ? 1 : 0)) return true;
        for (const key of keys) {
            if (Array.isArray(value) && key === "length") continue;
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (descriptor && "value" in descriptor) frames.push({ value: descriptor.value, depth: depth + 1 });
        }
    }
    return false;
}

function canonicalParams(name: string, params: unknown): CanonicalParams {
    const hash = createHash("sha256");
    hash.update(name);
    hash.update("\0");
    let buffer = Buffer.allocUnsafe(1024);
    let length = 0;
    let tooLarge = false;
    const emit = (part: string): void => {
        hash.update(part, "utf8");
        if (tooLarge) return;
        const bytes = Buffer.byteLength(part, "utf8");
        if (length + bytes > MAX_PARAMS_BYTES) {
            tooLarge = true;
            buffer = Buffer.alloc(0);
            return;
        }
        if (length + bytes > buffer.length) {
            let capacity = buffer.length;
            while (capacity < length + bytes) capacity = Math.min(capacity * 2, MAX_PARAMS_BYTES);
            const next = Buffer.allocUnsafe(capacity);
            buffer.copy(next, 0, 0, length);
            buffer = next;
        }
        length += buffer.write(part, length, bytes, "utf8");
    };
    const emitString = (value: string): void => {
        emit('"');
        let offset = 0;
        while (offset < value.length) {
            let end = Math.min(offset + STRING_CHUNK, value.length);
            const last = value.charCodeAt(end - 1);
            const next = value.charCodeAt(end);
            if (end < value.length && last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
            emit(JSON.stringify(value.slice(offset, end)).slice(1, -1));
            offset = end;
        }
        emit('"');
    };
    const active = new Set<object>();
    const frames: Frame[] = [];
    const start = (value: unknown): void => {
        if (value === null) {
            emit("null");
        } else if (typeof value === "boolean") {
            emit(value ? "true" : "false");
        } else if (typeof value === "string") {
            emitString(value);
        } else if (typeof value === "number" && Number.isFinite(value)) {
            emit(JSON.stringify(value));
        } else if (typeof value === "object") {
            if (active.has(value)) throw new Error("Cyclic input");
            if (Array.isArray(value)) {
                if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) throw new Error("Invalid array");
                active.add(value);
                emit("[");
                frames.push({ kind: "array", value, index: 0 });
            } else {
                if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error("Invalid object");
                const keys = Reflect.ownKeys(value);
                if (keys.some(key => typeof key !== "string")) throw new Error("Invalid object key");
                active.add(value);
                emit("{");
                const definedKeys = (keys as string[]).filter(key => {
                    const descriptor = Object.getOwnPropertyDescriptor(value, key);
                    return !descriptor || !descriptor.enumerable || !("value" in descriptor) || descriptor.value !== undefined;
                });
                frames.push({ kind: "object", value: value as Record<string, unknown>, keys: definedKeys.sort(), index: 0 });
            }
        } else {
            throw new Error("Invalid JSON value");
        }
    };
    start(params);
    while (frames.length) {
        const frame = frames[frames.length - 1]!;
        const total = frame.kind === "array" ? frame.value.length : frame.keys.length;
        if (frame.index === total) {
            emit(frame.kind === "array" ? "]" : "}");
            active.delete(frame.value);
            frames.pop();
            continue;
        }
        if (frame.index > 0) emit(",");
        const key = frame.kind === "array" ? String(frame.index) : frame.keys[frame.index]!;
        frame.index++;
        const descriptor = Object.getOwnPropertyDescriptor(frame.value, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) throw new Error("Invalid JSON property");
        if (frame.kind === "object") {
            emitString(key);
            emit(":");
        }
        start(descriptor.value);
    }
    const result = hash.digest("hex");
    return { hash: result, params: tooLarge ? null : JSON.parse(buffer.toString("utf8", 0, length)) as unknown, tooLarge };
}

function taskReplay(name: string, result: unknown): unknown {
    if (!name.endsWith("_task") && !name.endsWith("_todo")) return result;
    if (!result || typeof result !== "object" || Array.isArray(result)
        || !("id" in result) || !("kind" in result) || ("epic" in result && "epicName" in result)) return result;
    return {
        ...result,
        ...("epic" in result ? {} : { epic: null }),
        ...("epicName" in result ? {} : { epicName: null }),
    };
}

export function runStoreIdempotentOperation(
    context: Context, store: ArcStore, name: string, params: unknown, options: ArcIdempotencyOptions,
): ArcIdempotentOperationResult {
    if (!(WRITE_NAMES as readonly string[]).includes(name)) return { code: "invalid_request", message: "Operation is not an idempotent write" };
    if (!options || !validIdempotencyIdentity(options.key, options.subject)) {
        return { code: "invalid_request", message: "Invalid idempotency options" };
    }
    let canonical: CanonicalParams;
    let requestHash: string;
    try {
        const distinctCallerInput = options.callerInput !== undefined && options.callerInput !== params;
        if (exceedsStructuralLimits(params) || (distinctCallerInput && exceedsStructuralLimits(options.callerInput))) {
            return { code: "too_large", message: "Arc operation parameters are too large" };
        }
        canonical = canonicalParams(name, params);
        requestHash = distinctCallerInput ? canonicalParams(name, options.callerInput).hash : canonical.hash;
    } catch {
        return { code: "invalid_request", message: "Invalid JSON parameters" };
    }
    const pinnedPorts: ArcOperationPorts = {
        store: () => store,
        identity: () => ({ account: context.account, place: context.place }),
    };
    const result = runIdempotentWrite(context, { key: options.key, subject: options.subject, requestHash }, () => {
        if (canonical.tooLarge) return { code: "too_large", message: "Arc operation parameters are too large" } satisfies ArcOperationError;
        return runArcOperation(pinnedPorts, name, canonical.params);
    });
    if (options.callerInput !== undefined && canonical.tooLarge
        && (result === null || typeof result !== "object" || !("code" in result))) {
        return { code: "too_large", message: "Arc operation parameters are too large" };
    }
    return taskReplay(name, result) as ArcIdempotentOperationResult;
}

export function runIdempotentArcOperation<N extends ArcIdempotentOperationName>(
    ports: ArcOperationPorts, name: N, params: ArcOperationParams[NoInfer<N>], options: ArcIdempotencyOptions,
): ArcOperationResult<N>;
export function runIdempotentArcOperation(
    ports: ArcOperationPorts, name: string, params: unknown, options: ArcIdempotencyOptions,
): ArcIdempotentOperationResult;
export function runIdempotentArcOperation(
    ports: ArcOperationPorts, name: string, params: unknown, options: ArcIdempotencyOptions,
): ArcIdempotentOperationResult {
    try {
        if (!(WRITE_NAMES as readonly string[]).includes(name)) return { code: "invalid_request", message: "Operation is not an idempotent write" };
        if (!options || !validIdempotencyIdentity(options.key, options.subject)) {
            return { code: "invalid_request", message: "Invalid idempotency options" };
        }
        const store = ports.store();
        if (!store) return { code: "unavailable", message: "Arc store is unavailable" };
        return store.runIdempotentWrite(name, params, options);
    } catch (error) {
        return arcUnavailableError(error);
    }
}

import { createHmac, timingSafeEqual } from "node:crypto";

import type { JsonValue } from "../../src/sdk/hooks.ts";
import type { VeraExtensionRequestContext, VeraExtensionRequestOrigin } from "../../src/sdk/extensions.ts";
import { NotesRefusal } from "./store/refusal.ts";

// Bound at load, so a page that replaces globalThis.fetch does not reroute the Notes wire.
const nativeFetch = globalThis.fetch;

export const NOTES_PROCESS_MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface NotesEndpoint {
    readonly url: string;
    readonly token: string;
}

export interface NotesCaller {
    readonly origin?: VeraExtensionRequestOrigin;
    readonly caller?: string;
}

export class NotesProcessError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

export class NotesProcessUnreachable extends Error {}

export function callerOf(context: VeraExtensionRequestContext | undefined): NotesCaller {
    return {
        ...(context?.origin === undefined ? {} : { origin: context.origin }),
        ...(typeof context?.caller === "string" ? { caller: context.caller } : {}),
    };
}

export function signCaller(secret: string, caller: NotesCaller): string {
    const claims = Buffer.from(JSON.stringify(caller), "utf8").toString("base64url");
    return `${claims}.${mac(secret, claims)}`;
}

export function verifyCaller(secret: string, token: string): NotesCaller | undefined {
    const dot = token.indexOf(".");
    if (dot <= 0) return undefined;
    const claims = token.slice(0, dot);
    // Compared as text: decoding first would accept other spellings of the same signature.
    const given = Buffer.from(token.slice(dot + 1), "utf8");
    const expected = Buffer.from(mac(secret, claims), "utf8");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
    try {
        return parseCaller(JSON.parse(Buffer.from(claims, "base64url").toString("utf8")));
    } catch {
        return undefined;
    }
}

export function parseEndpoint(value: unknown): NotesEndpoint {
    const input = value as Partial<NotesEndpoint> | null;
    if (input === null || typeof input !== "object" || typeof input.url !== "string" || typeof input.token !== "string"
        || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(input.url)) {
        throw new Error("Notes returned an invalid endpoint");
    }
    return { url: input.url, token: input.token };
}

// Retrying is safe only when the request never reached a handler: a refused connection or a token from an earlier run.
export function isStaleEndpoint(error: unknown): boolean {
    return error instanceof NotesProcessUnreachable || (error instanceof NotesProcessError && error.status === 401);
}

export async function callNotesProcess(
    endpoint: NotesEndpoint,
    name: string,
    payload: JsonValue | undefined,
    signal: AbortSignal,
): Promise<JsonValue> {
    let response: Response;
    try {
        response = await nativeFetch(`${endpoint.url}/r/${name}`, {
            method: "POST",
            headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
            body: JSON.stringify(payload ?? null),
            signal,
        });
    } catch (error) {
        if (signal.aborted) throw signal.reason ?? error;
        if (isRefused(error)) throw new NotesProcessUnreachable("The Notes process is not running");
        if (isReset(error)) throw new NotesProcessError("The Notes process stopped before it answered", 502);
        throw error;
    }
    let body: { value?: JsonValue; error?: unknown; refusal?: unknown };
    try {
        body = await response.json() as typeof body;
    } catch {
        throw new NotesProcessError("The Notes process sent an unreadable reply", 502);
    }
    if (response.ok) return body.value ?? null;
    const message = typeof body.error === "string" && body.error ? body.error : "Notes request failed.";
    const refusal = body.refusal;
    if (refusal === 400 || refusal === 404 || refusal === 409 || refusal === 413) throw new NotesRefusal(message, refusal);
    throw new NotesProcessError(message, response.status);
}

export function errorReply(error: unknown): { body: { error: string; refusal?: number }; status: number } {
    const message = error instanceof Error && error.message ? error.message : "Notes request failed.";
    if (error instanceof NotesRefusal) return { body: { error: message, refusal: error.status }, status: 422 };
    return { body: { error: message }, status: 500 };
}

function isRefused(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    return code === "ConnectionRefused" || code === "ECONNREFUSED";
}

// A reset can follow a handled write, so it is reported and never retried.
function isReset(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    return code === "ECONNRESET" || code === "ConnectionClosed" || code === "EPIPE";
}

function mac(secret: string, claims: string): string {
    return createHmac("sha256", secret).update(claims).digest("base64url");
}

// The claims are signed by the host, so they are trusted; the runtime decides what each origin may do.
function parseCaller(value: unknown): NotesCaller | undefined {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    const input = value as { origin?: unknown; caller?: unknown };
    if (input.caller !== undefined && typeof input.caller !== "string") return undefined;
    const caller = input.caller as string | undefined;
    if (input.origin === undefined) return caller === undefined ? {} : { caller };
    const origin = input.origin as Record<string, unknown> | null;
    if (origin === null || typeof origin !== "object" || typeof origin.kind !== "string") return undefined;
    const kept: Record<string, string> = { kind: origin.kind };
    for (const field of ["extensionId", "pageId"]) {
        if (typeof origin[field] === "string") kept[field] = origin[field] as string;
    }
    const parsed = kept as unknown as VeraExtensionRequestOrigin;
    return caller === undefined ? { origin: parsed } : { origin: parsed, caller };
}

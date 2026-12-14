import type {
    VeraExtensionApi,
    VeraExtensionRequestContext,
    VeraExtensionToolRequest,
    VeraExtensionToolResult,
} from "../../../src/sdk/extensions.ts";
import type { NotesProcess } from "../notes-process.ts";

export const STORAGE_READ = "extension.storage.read";
export const STORAGE_WRITE = "extension.storage.write";

export const ID_FIELD = { type: "string", description: "Note id." } as const;

export function output(value: unknown): VeraExtensionToolResult {
    return { output: JSON.stringify(value) };
}

export function errorResult(error: unknown): VeraExtensionToolResult {
    const message = error instanceof Error && error.message ? error.message : "Notes request failed.";
    return { output: JSON.stringify({ error: message }), isError: true };
}

export async function runSafely(run: () => VeraExtensionToolResult | Promise<VeraExtensionToolResult>): Promise<VeraExtensionToolResult> {
    try {
        return await run();
    } catch (error) {
        return errorResult(error);
    }
}

export function stringInput(input: Readonly<Record<string, unknown>>, key: string): string {
    const value = input[key];
    if (typeof value !== "string") throw new Error(`${key} must be a string`);
    return value;
}

export function optionalInteger(input: Readonly<Record<string, unknown>>, key: string): number | undefined {
    const value = input[key];
    if (value === undefined) return undefined;
    if (!Number.isSafeInteger(value) || (value as number) <= 0) {
        throw new Error(`${key} must be a positive integer`);
    }
    return value as number;
}

export function readContext(request: VeraExtensionToolRequest): VeraExtensionRequestContext {
    return { signal: request.signal, origin: { kind: "host-extension" } };
}

export function writeContext(request: VeraExtensionToolRequest): VeraExtensionRequestContext {
    if (request.sessionId === undefined || request.sessionId.length === 0) {
        throw new Error("Notes writes need a stored session");
    }
    return { ...readContext(request), caller: `agent:${request.sessionId}` };
}

export async function notesRequest(
    process: NotesProcess,
    name: Parameters<NotesProcess["request"]>[0],
    payload: Record<string, unknown>,
    request: VeraExtensionToolRequest,
    write: boolean,
): Promise<unknown> {
    return await process.request(
        name,
        payload as never,
        write ? writeContext(request) : readContext(request),
    );
}

export function notice(
    vera: VeraExtensionApi,
    note: { readonly id: string; readonly title: string },
): NonNullable<VeraExtensionToolResult["presentation"]> {
    const url = vera.annex.pageUrl("notes");
    if (url === undefined) return { kind: "tool_notice", text: "The Notes page is unavailable." };
    const title = (note.title.trim() || "Untitled note").slice(0, 120);
    return {
        kind: "tool_notice",
        text: `Notes page: ${url}?note=${encodeURIComponent(note.id)}`,
        link: { title, page: "notes", query: { note: note.id } },
    };
}

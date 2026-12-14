import type { VeraExtensionApi } from "../../../src/sdk/extensions.ts";
import type { PatchOperation } from "../core/patch.ts";
import type { NotesProcess } from "../notes-process.ts";
import { NOTE_TOOL_DESCRIPTIONS } from "./descriptions.ts";
import {
    ID_FIELD,
    notesRequest,
    notice,
    optionalInteger,
    output,
    runSafely,
    STORAGE_READ,
    STORAGE_WRITE,
    stringInput,
} from "./common.ts";

export function registerNotesTools(vera: VeraExtensionApi, process: () => NotesProcess): void {
    vera.tools.register({
        name: "note_find",
        description: NOTE_TOOL_DESCRIPTIONS.note_find,
        inputSchema: {
            type: "object",
            properties: {
                query: { type: "string", description: "Words to find." },
                limit: { type: "integer", description: "Hits, at most 100, default 20." },
            },
            required: ["query"],
            additionalProperties: false,
        },
        permissionOperation: STORAGE_READ,
        enabledByDefault: false,
        run: (request) => runSafely(async () => {
            const page = await notesRequest(process(), "find", {
                query: stringInput(request.input, "query"),
                limit: optionalInteger(request.input, "limit"),
            }, request, false) as {
                notes: readonly { id: string; title: string; updatedAt: number; snippet: string }[];
            };
            return output({
                notes: page.notes.map((note) => ({
                    id: note.id,
                    title: note.title,
                    updated: note.updatedAt,
                    snippet: note.snippet,
                })),
            });
        }),
    });
    vera.tools.register({
        name: "note_read",
        description: NOTE_TOOL_DESCRIPTIONS.note_read,
        inputSchema: {
            type: "object",
            properties: {
                id: ID_FIELD,
                heading: { type: "string", description: "Exact heading text." },
                offset: { type: "integer", description: "First line, starting at 1, default 1." },
                limit: { type: "integer", description: "Lines, at most 2000, default 2000." },
            },
            required: ["id"],
            additionalProperties: false,
        },
        permissionOperation: STORAGE_READ,
        enabledByDefault: false,
        run: (request) => runSafely(async () => output(await notesRequest(process(), "read-page", {
            id: stringInput(request.input, "id"),
            heading: request.input.heading,
            offset: optionalInteger(request.input, "offset"),
            limit: optionalInteger(request.input, "limit"),
        }, request, false))),
    });
    vera.tools.register({
        name: "note_create",
        description: NOTE_TOOL_DESCRIPTIONS.note_create,
        inputSchema: {
            type: "object",
            properties: {
                title: { type: "string", description: "Note title." },
                text: { type: "string", description: "Markdown text, at most 1 MiB UTF-8." },
            },
            required: ["title", "text"],
            additionalProperties: false,
        },
        permissionOperation: STORAGE_WRITE,
        enabledByDefault: false,
        run: (request) => runSafely(async () => {
            const title = stringInput(request.input, "title");
            const created = await notesRequest(process(), "create", {
                title,
                text: stringInput(request.input, "text"),
            }, request, true) as { id: string };
            return {
                ...output({ id: created.id, rev: 1 }),
                presentation: notice(vera, { id: created.id, title }),
            };
        }),
    });
    vera.tools.register({
        name: "note_patch",
        description: NOTE_TOOL_DESCRIPTIONS.note_patch,
        inputSchema: {
            type: "object",
            properties: {
                id: ID_FIELD,
                base_rev: { type: "integer", description: "Revision read, starting at 1." },
                ops: {
                    type: "array",
                    description: "Ordered anchored operations.",
                    items: {
                        type: "object",
                        properties: {
                            op: { type: "string", enum: ["replace", "insert_before", "insert_after"], description: "Operation kind." },
                            anchor: { type: "string", description: "Unique exact note text." },
                            text: { type: "string", description: "New Markdown text." },
                        },
                        required: ["op", "anchor", "text"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["id", "base_rev", "ops"],
            additionalProperties: false,
        },
        permissionOperation: STORAGE_WRITE,
        enabledByDefault: false,
        run: (request) => runSafely(async () => {
            const id = stringInput(request.input, "id");
            const baseRev = optionalInteger(request.input, "base_rev");
            if (baseRev === undefined) throw new Error("base_rev is required");
            const result = await notesRequest(process(), "patch", {
                id, base_rev: baseRev, ops: operations(request.input.ops),
            }, request, true) as {
                ok: boolean; rev?: number; kept_ids?: unknown; escaped?: unknown; title?: string;
                broken_links?: unknown; broken_links_total?: unknown;
            };
            if (!result.ok) return { ...output(result), isError: true };
            return {
                ...output({
                    rev: result.rev,
                    kept_ids: result.kept_ids,
                    escaped: result.escaped,
                    broken_links: result.broken_links,
                    broken_links_total: result.broken_links_total,
                }),
                presentation: notice(vera, { id, title: result.title ?? "" }),
            };
        }),
    });
}

function operations(value: unknown): PatchOperation[] {
    if (!Array.isArray(value)) throw new Error("ops must be an array");
    return value.map((item: unknown): PatchOperation => {
        if (item === null || typeof item !== "object" || Array.isArray(item)) {
            throw new Error("each operation must be an object");
        }
        const fields = item as Record<string, unknown>;
        const op = fields.op;
        if (op !== "replace" && op !== "insert_before" && op !== "insert_after") {
            throw new Error("invalid operation kind");
        }
        return { op, anchor: stringInput(fields, "anchor"), text: stringInput(fields, "text") };
    });
}

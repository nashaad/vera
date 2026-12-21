import { describeBoard } from "../core/describe";
import type { Op } from "../core/types";
import type { BoardService } from "../service";
import type { OpenConflict } from "../store";
import { TOOL_AUTHOR } from "./board-store";

export interface ToolRequest {
    readonly input: Readonly<Record<string, unknown>>;
}

export interface ToolResult {
    readonly output: string;
    readonly isError?: boolean;
    readonly presentation?: ToolPresentation;
}

export interface ToolPresentation {
    readonly kind: "tool_notice";
    readonly text: string;
    readonly link?: { title: string; page: string; query: Record<string, string> };
}

export interface ToolSpec {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
    readonly permissionOperation: string;
    readonly run: (request: ToolRequest) => Promise<ToolResult>;
}

export interface ToolHost {
    readonly tools: { register(spec: ToolSpec): void };
    pageUrl(pageId: string): string | undefined;
}

const STORAGE_READ = "extension.storage.read";
const STORAGE_WRITE = "extension.storage.write";
const PAGE_ID = "whiteboard";
const LIST_LIMIT = 50;
const READ_ELEMENT_LIMIT = 400;
const TITLE_LIMIT = 120;
const VALUE_LIMIT = 80;

const OP_DESCRIPTION = [
    "ops: an array of at most 200 objects, each one of:",
    '{"op":"add","element":{"type":"box|ellipse|diamond|text|arrow" (required), "id"?, "x"?, "y"?, "width"?, "height"?, "text"?, "color"?, "from"?, "to"?}}.',
    "from and to are element ids and apply to arrows. An arrow with from and to is joined to those elements.",
    "x and y are the top left corner in pixels. Without both, the shape goes to the right of everything else. Leave at least 80 pixels between shapes, and do not put a shape in the path of an arrow.",
    '{"op":"change","id":"<element id>","set":{"x"?, "y"?, "width"?, "height"?, "text"?, "color"?}}.',
    '{"op":"remove","id":"<element id>"}.',
    "Element ids come from whiteboard_read. Ids of added elements are returned by this tool.",
].join("\n");

export function registerWhiteboardTools(host: ToolHost, service: BoardService): void {
    host.tools.register({
        name: "whiteboard_create",
        description: "Create an empty drawing with a title. Returns its id.",
        inputSchema: {
            type: "object",
            properties: { title: { type: "string", description: "Title of the drawing." } },
            required: ["title"],
            additionalProperties: false,
        },
        permissionOperation: STORAGE_WRITE,
        run: (request) => runSafely(() => createBoard(host, service, request)),
    });
    host.tools.register({
        name: "whiteboard_read",
        description: [
            "Without board, list drawings as id, title and rev, newest first, at most 50.",
            "With board, describe one drawing: each element with its id, type, text, position and size, arrows with their ends, and open conflicts.",
            "The first line gives the rev. Pass it as base_rev to whiteboard_edit. Descriptions list at most 400 elements.",
        ].join(" "),
        inputSchema: {
            type: "object",
            properties: { board: { type: "string", description: "Drawing id. Omit to list drawings." } },
            additionalProperties: false,
        },
        permissionOperation: STORAGE_READ,
        run: (request) => runSafely(() => readBoard(service, request)),
    });
    host.tools.register({
        name: "whiteboard_edit",
        description: [
            "Apply ops to a drawing in one write.",
            "base_rev is the rev from the last whiteboard_read of that drawing, or from whiteboard_create for a new one.",
            "The result gives the new rev, created ids and conflicts.",
            OP_DESCRIPTION,
        ].join("\n"),
        inputSchema: {
            type: "object",
            properties: {
                board: { type: "string", description: "Drawing id." },
                base_rev: { type: "integer", description: "Rev from the last whiteboard_read, or from whiteboard_create for a new drawing." },
                ops: { type: "array", items: { type: "object" }, description: "The changes to apply, in order." },
            },
            required: ["board", "base_rev", "ops"],
            additionalProperties: false,
        },
        permissionOperation: STORAGE_WRITE,
        run: (request) => runSafely(() => editBoard(host, service, request)),
    });
}

async function runSafely(work: () => Promise<ToolResult>): Promise<ToolResult> {
    try {
        return await work();
    } catch (error) {
        const message = error instanceof Error && error.message ? error.message : "whiteboard request failed";
        return { output: message, isError: true };
    }
}

async function createBoard(host: ToolHost, service: BoardService, request: ToolRequest): Promise<ToolResult> {
    const title = requireString(request.input, "title");
    const id = await service.create(title, TOOL_AUTHOR);
    const { rev } = await service.read(id);
    return withNotice({ output: `Created drawing ${id}.\nrev ${rev}` }, boardNotice(host, id, title));
}

async function readBoard(service: BoardService, request: ToolRequest): Promise<ToolResult> {
    const board = optionalString(request.input, "board");
    if (board === undefined) {
        return { output: await listText(service) };
    }
    const found = await service.read(board);
    const conflicts = await service.openConflicts(board);
    const described = describeBoard(found.elements, found.title, found.rev, { limit: READ_ELEMENT_LIMIT });
    const conflictLines = conflicts.map(conflictLine);
    return { output: [described.text, ...conflictLines].join("\n") };
}

async function listText(service: BoardService): Promise<string> {
    const all = await service.list();
    const newest = all.slice().reverse();
    const shown = newest.slice(0, LIST_LIMIT);
    const lines = shown.map((board) => `${board.id} "${board.title}" rev ${board.rev}`);
    if (all.length > shown.length) {
        lines.push(`... ${all.length - shown.length} more drawings not shown`);
    }
    return lines.length === 0 ? "No drawings." : lines.join("\n");
}

async function editBoard(host: ToolHost, service: BoardService, request: ToolRequest): Promise<ToolResult> {
    const board = requireString(request.input, "board");
    const baseRev = requireInteger(request.input, "base_rev");
    const ops = requireArray(request.input, "ops") as Op[];
    const result = await service.patch(board, { baseRev, author: TOOL_AUTHOR, ops });
    const lines = [`rev ${result.rev}`];
    if (result.createdIds.length > 0) {
        lines.push(`created ${result.createdIds.join(" ")}`);
    }
    for (const conflict of result.conflicts) {
        lines.push(conflictLine(conflict));
    }
    const title = (await service.read(board)).title;
    return withNotice({ output: lines.join("\n") }, boardNotice(host, board, title));
}

export function conflictLine(conflict: OpenConflict): string {
    if (conflict.field === "deleted") {
        return `conflict ${conflict.id} on ${conflict.elementId}: one side deleted it, the other changed it, it was kept`;
    }
    return `conflict ${conflict.id} on ${conflict.elementId}, ${conflict.field}: kept ${valueText(conflict.kept)}, not applied ${valueText(conflict.mine)}`;
}

function valueText(value: unknown): string {
    const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
    return JSON.stringify(text.slice(0, VALUE_LIMIT));
}

function withNotice(result: ToolResult, notice: ToolPresentation | undefined): ToolResult {
    return notice === undefined ? result : { ...result, presentation: notice };
}

function boardNotice(host: ToolHost, id: string, title: string): ToolPresentation | undefined {
    const url = host.pageUrl(PAGE_ID);
    if (url === undefined) {
        return undefined;
    }
    const shortTitle = (title.trim() || "Untitled drawing").slice(0, TITLE_LIMIT);
    return {
        kind: "tool_notice",
        text: `Whiteboard page: ${url}?board=${encodeURIComponent(id)}`,
        link: { title: shortTitle, page: PAGE_ID, query: { board: id } },
    };
}

function requireString(input: Readonly<Record<string, unknown>>, key: string): string {
    const value = input[key];
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`${key} must be a non-empty string`);
    }
    return value;
}

function optionalString(input: Readonly<Record<string, unknown>>, key: string): string | undefined {
    return input[key] === undefined ? undefined : requireString(input, key);
}

function requireInteger(input: Readonly<Record<string, unknown>>, key: string): number {
    const value = input[key];
    if (!Number.isSafeInteger(value)) {
        throw new Error(`${key} must be a whole number`);
    }
    return value as number;
}

function requireArray(input: Readonly<Record<string, unknown>>, key: string): unknown[] {
    const value = input[key];
    if (!Array.isArray(value)) {
        throw new Error(`${key} must be a list`);
    }
    return value;
}

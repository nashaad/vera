import { decodeSubagentCursor } from "./subagent-cursor.ts";
import type { RegisteredTool, ToolExecutionResult } from "./types.ts";

const SUBAGENT_ID = { type: "string" } as const;
const CURSOR = { type: "string" } as const;
const LIMIT = { type: "integer", minimum: 1 } as const;
const PARENT_TOOLS = ["subagent", "async_subagent"] as const;

function invalid(code: string): ToolExecutionResult {
    return { kind: "output", isError: true, output: JSON.stringify({ error: code }) };
}

function requiredString(value: unknown): string | undefined {
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalString(value: unknown): string | undefined | null {
    if (value === undefined) return undefined;
    return typeof value === "string" && value.length > 0 ? value : null;
}

function positiveInteger(value: unknown): number | undefined | null {
    if (value === undefined) return undefined;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

export const listSubagentsTool: RegisteredTool = {
    group: "subagents",
    parallel: true,
    effectType: "list_subagents",
    permissionOperation: "agent.roster",
    requiresTools: PARENT_TOOLS,
    definition: {
        name: "list_subagents",
        description: "List your background subagents and their status, up to 40 at a time. Pass next_cursor as cursor to get more.",
        inputSchema: {
            type: "object",
            properties: { cursor: CURSOR, limit: LIMIT },
            additionalProperties: false,
        },
    },
    async execute(input) {
        const cursor = optionalString(input.cursor);
        if (cursor === null || (cursor !== undefined && cursor.length > 1_024)) return invalid("invalid_page");
        const limit = positiveInteger(input.limit);
        if (limit === null) return invalid("invalid_limit");
        return {
            kind: "effect",
            effect: {
                type: "list_subagents",
                ...(cursor === undefined ? {} : { cursor }),
                ...(limit === undefined ? {} : { limit }),
            },
        };
    },
};

export const readSubagentTool: RegisteredTool = {
    group: "subagents",
    parallel: true,
    effectType: "read_subagent",
    permissionOperation: "agent.roster",
    requiresTools: PARENT_TOOLS,
    definition: {
        name: "read_subagent",
        description: "Read one of your background subagents: its status, current tool, any question or approval it is waiting on, and its recent activity, newest first. Pass next as cursor to read older activity. Pass request_id to read a waiting approval in full.",
        inputSchema: {
            type: "object",
            properties: {
                subagent_id: SUBAGENT_ID,
                cursor: CURSOR,
                limit: LIMIT,
                request_id: { type: "string" },
            },
            required: ["subagent_id"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const subagentId = requiredString(input.subagent_id);
        if (subagentId === undefined) return invalid("invalid_input");
        const requestId = optionalString(input.request_id);
        if (requestId === null) return invalid("invalid_input");
        const limit = positiveInteger(input.limit);
        if (limit === null) return invalid("invalid_limit");
        const cursorValue = optionalString(input.cursor);
        if (cursorValue === null) return invalid("invalid_cursor");
        if (cursorValue === undefined) {
            return {
                kind: "effect",
                effect: requestId === undefined
                    ? { type: "read_subagent", subagentId, ...(limit === undefined ? {} : { limit }) }
                    : { type: "read_subagent", subagentId, requestId, requestOffset: 0 },
            };
        }
        const cursor = decodeSubagentCursor(cursorValue);
        if (cursor === undefined) return invalid("invalid_cursor");
        if (requestId !== undefined) {
            if (cursor.kind !== "request") return invalid("invalid_cursor");
            return {
                kind: "effect",
                effect: { type: "read_subagent", subagentId, requestId, requestOffset: cursor.offset },
            };
        }
        if (cursor.kind === "request") return invalid("invalid_cursor");
        if (cursor.kind === "requests") {
            return {
                kind: "effect",
                effect: { type: "read_subagent", subagentId, requestsOffset: cursor.offset },
            };
        }
        return {
            kind: "effect",
            effect: { type: "read_subagent", subagentId, cursor: cursorValue, ...(limit === undefined ? {} : { limit }) },
        };
    },
};

export const interruptSubagentTool: RegisteredTool = {
    group: "subagents",
    parallel: true,
    effectType: "interrupt_subagent",
    permissionOperation: "agent.close",
    requiresTools: PARENT_TOOLS,
    definition: {
        name: "interrupt_subagent",
        description: "Stop the current turn of one of your background subagents. Its session stays open, and you can send it more work with message_subagent.",
        inputSchema: {
            type: "object",
            properties: { subagent_id: SUBAGENT_ID },
            required: ["subagent_id"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const subagentId = requiredString(input.subagent_id);
        if (subagentId === undefined) return invalid("invalid_input");
        return { kind: "effect", effect: { type: "interrupt_subagent", subagentId } };
    },
};

export const answerSubagentTool: RegisteredTool = {
    group: "subagents",
    parallel: true,
    effectType: "answer_subagent",
    permissionOperation: "agent.message",
    requiresTools: PARENT_TOOLS,
    definition: {
        name: "answer_subagent",
        description: "Answer a question one of your background subagents asked with ask_parent. If the question has timed out, use message_subagent instead.",
        inputSchema: {
            type: "object",
            properties: {
                subagent_id: SUBAGENT_ID,
                request_id: { type: "string" },
                answer: { type: "string" },
            },
            required: ["subagent_id", "request_id", "answer"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const subagentId = requiredString(input.subagent_id);
        const requestId = requiredString(input.request_id);
        const answer = typeof input.answer === "string" ? input.answer : undefined;
        if (subagentId === undefined || requestId === undefined || answer === undefined) {
            return invalid("invalid_input");
        }
        return {
            kind: "effect",
            effect: { type: "answer_subagent", subagentId, requestId, answer },
        };
    },
};

export const askParentTool: RegisteredTool = {
    group: "subagents",
    parallel: false,
    effectType: "ask_parent",
    permissionOperation: "agent.message",
    definition: {
        name: "ask_parent",
        description: "Ask your parent one question and wait up to five minutes for the answer. Use it only when you cannot continue without the answer.",
        inputSchema: {
            type: "object",
            properties: { question: { type: "string" } },
            required: ["question"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const question = requiredString(input.question);
        if (question === undefined || question.trim().length === 0) return invalid("invalid_input");
        return { kind: "effect", effect: { type: "ask_parent", question } };
    },
};

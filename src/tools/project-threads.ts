import type { RegisteredTool } from "./types.ts";

const MAX_TEXT_BYTES = 32_768;

export const startThreadTool: RegisteredTool = {
    effectType: "start_thread",
    permissionOperation: "agent.spawn",
    permissionInputs: [{ field: "folder", kind: "path", verb: "write" }],
    agents: ["coordinator"],
    definition: {
        name: "start_thread",
        description: [
            "Start a thread for one piece of project work. A thread is a full",
            "session, not a subagent. Give it a title, a brief for what it should",
            "do, and the person's exact words in forwarded when you are passing",
            "them on.",
        ].join(" "),
        inputSchema: {
            type: "object",
            properties: {
                title: {
                    type: "string",
                    description: "A short title, 1 to 200 bytes.",
                },
                brief: {
                    type: "string",
                    description: "What the thread should do. Your own context, not the person's words.",
                },
                forwarded: {
                    type: "string",
                    description: "The person's exact words, when you are forwarding them.",
                },
                folder: {
                    type: "string",
                    description: "Where the thread runs. Defaults to this coordinator's workspace.",
                },
            },
            required: ["title", "brief"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const title = text(input.title, "title", 200);
        const brief = text(trimmed(input.brief), "brief", MAX_TEXT_BYTES);
        const forwarded = forwardedText(input.forwarded, MAX_TEXT_BYTES);
        const folder = optionalText(input.folder, "folder", 4_096);
        return {
            kind: "effect",
            effect: {
                type: "start_thread",
                title,
                brief,
                ...(forwarded === undefined ? {} : { forwarded }),
                ...(folder === undefined ? {} : { folder }),
            },
        };
    },
};

export const messageThreadTool: RegisteredTool = {
    effectType: "message_thread",
    permissionOperation: "agent.message",
    agents: ["coordinator"],
    definition: {
        name: "message_thread",
        description: [
            "Send a message to a thread in this project. Put your own context in",
            "message and the person's exact words in forwarded. At least one is",
            "required. A thread that is not running is resumed.",
        ].join(" "),
        inputSchema: {
            type: "object",
            properties: {
                thread_id: {
                    type: "string",
                    description: "The thread's id from this project.",
                },
                message: {
                    type: "string",
                    description: "Your own context for the thread.",
                },
                forwarded: {
                    type: "string",
                    description: "The person's exact words, when you are forwarding them.",
                },
            },
            required: ["thread_id"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const threadId = text(input.thread_id, "thread_id", 200);
        const message = optionalText(trimmed(input.message), "message", MAX_TEXT_BYTES);
        const forwarded = forwardedText(input.forwarded, MAX_TEXT_BYTES);
        if (message === undefined && forwarded === undefined) {
            throw new Error("Give message or forwarded.");
        }
        return {
            kind: "effect",
            effect: {
                type: "message_thread",
                threadId,
                ...(message === undefined ? {} : { message }),
                ...(forwarded === undefined ? {} : { forwarded }),
            },
        };
    },
};

export const readThreadTool: RegisteredTool = {
    effectType: "read_thread",
    permissionOperation: "agent.roster",
    parallel: true,
    agents: ["coordinator"],
    definition: {
        name: "read_thread",
        description: [
            "Read a thread's most recent messages in this project, oldest first.",
            "Returns user and assistant text only, not tool calls or files. Give",
            "message_id and offset to read one message in 32 KiB pages.",
        ].join(" "),
        inputSchema: {
            type: "object",
            properties: {
                thread_id: {
                    type: "string",
                    description: "The thread's id from this project.",
                },
                limit: {
                    type: "integer",
                    description: "How many messages to return, 1 to 50. Defaults to 20.",
                    minimum: 1,
                    maximum: 50,
                },
                message_id: {
                    type: "string",
                    description: "The id of one message to read in full.",
                },
                offset: {
                    type: "integer",
                    description: "Byte offset into that message. Defaults to 0.",
                    minimum: 0,
                },
            },
            required: ["thread_id"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const threadId = text(input.thread_id, "thread_id", 200);
        const limit = optionalInteger(input.limit, "limit", 1, 50);
        const messageId = optionalText(input.message_id, "message_id", 200);
        const offset = optionalInteger(input.offset, "offset", 0, Number.MAX_SAFE_INTEGER);
        if (offset !== undefined && messageId === undefined) {
            throw new Error("offset needs message_id.");
        }
        return {
            kind: "effect",
            effect: {
                type: "read_thread",
                threadId,
                ...(limit === undefined ? {} : { limit }),
                ...(messageId === undefined ? {} : { messageId }),
                ...(offset === undefined ? {} : { offset }),
            },
        };
    },
};

export const threadStatusTool: RegisteredTool = {
    effectType: "thread_status",
    permissionOperation: "agent.roster",
    parallel: true,
    agents: ["coordinator"],
    definition: {
        name: "thread_status",
        description: [
            "Report every thread in this project with its title, status, live",
            "flag and last update.",
        ].join(" "),
        inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
    async execute() {
        return { kind: "effect", effect: { type: "thread_status" } };
    },
};

export const closeThreadTool: RegisteredTool = {
    effectType: "close_thread",
    permissionOperation: "agent.close",
    agents: ["coordinator"],
    definition: {
        name: "close_thread",
        description: [
            "Close a thread's live session and its subagents. The transcript and",
            "the thread's place in the project are kept.",
        ].join(" "),
        inputSchema: {
            type: "object",
            properties: {
                thread_id: {
                    type: "string",
                    description: "The thread's id from this project.",
                },
            },
            required: ["thread_id"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        return {
            kind: "effect",
            effect: {
                type: "close_thread",
                threadId: text(input.thread_id, "thread_id", 200),
            },
        };
    },
};

function trimmed(value: unknown): unknown {
    return typeof value === "string" ? value.trim() : value;
}

function text(value: unknown, field: string, maxBytes: number): string {
    if (typeof value !== "string") {
        throw new Error(`${field} must be a string.`);
    }
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes < 1 || bytes > maxBytes) {
        throw new Error(
            field === "title"
                ? "title must be 1 to 200 bytes."
                : field === "brief" || field === "message"
                    ? `${field} must be 1 to ${maxBytes} bytes.`
                    : `${field} must be at most ${maxBytes} bytes.`,
        );
    }
    return value;
}

function forwardedText(value: unknown, maxBytes: number): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw new Error("forwarded must be a string.");
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        throw new Error("forwarded must be the person's exact words.");
    }
    if (Buffer.byteLength(trimmed, "utf8") > maxBytes) {
        throw new Error(`forwarded must be at most ${maxBytes} bytes.`);
    }
    return trimmed;
}

function optionalText(
    value: unknown,
    field: string,
    maxBytes: number,
): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string") {
        throw new Error(`${field} must be a string.`);
    }
    if (Buffer.byteLength(value, "utf8") > maxBytes) {
        throw new Error(`${field} must be at most ${maxBytes} bytes.`);
    }
    return value.length === 0 ? undefined : value;
}

function optionalInteger(
    value: unknown,
    field: string,
    min: number,
    max: number,
): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new Error(
            field === "limit"
                ? "limit must be 1 to 50."
                : `${field} must be a non-negative integer.`,
        );
    }
    return value;
}

import type { RegisteredTool, ThreadReportStatus } from "./types.ts";

const MAX_TEXT_BYTES = 32_768;
const MAX_SUMMARY_CHARS = 200;
const REPORT_STATUSES = ["working", "needs_you", "ready_for_review", "done"] as const;

export const REPORT_TOOL_DESCRIPTION = [
    "Record this thread's status and a one-line summary on the project record.",
    "Call it when you finish work or are blocked.",
].join(" ");

export const startThreadTool: RegisteredTool = {
    group: "peers",
    placement: "internal",
    effectType: "start_thread",
    permissionOperation: "agent.spawn",
    permissionInputs: [{ field: "folder", kind: "path", verb: "write" }],
    agents: ["coordinator"],
    definition: {
        name: "start_thread",
        description: [
            "Start a thread for one piece of project work. A thread is a full",
            "session, not a subagent. Give it a title and a brief for what it should",
            "do. Vera attaches the person's message from this turn to the thread as",
            "written, so do not copy or restate it.",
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
        const folder = optionalText(input.folder, "folder", 4_096);
        return {
            kind: "effect",
            effect: {
                type: "start_thread",
                title,
                brief,
                ...(folder === undefined ? {} : { folder }),
            },
        };
    },
};

export const messageThreadTool: RegisteredTool = {
    group: "peers",
    placement: "internal",
    effectType: "message_thread",
    permissionOperation: "agent.message",
    agents: ["coordinator"],
    definition: {
        name: "message_thread",
        description: [
            "Send a message to a thread in this project. Put your own context in",
            "message. Vera attaches the person's message from this turn to the",
            "thread as written, so do not copy or restate it. A thread that is not",
            "running is resumed.",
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
            },
            required: ["thread_id", "message"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        const threadId = text(input.thread_id, "thread_id", 200);
        const message = text(trimmed(input.message), "message", MAX_TEXT_BYTES);
        return {
            kind: "effect",
            effect: {
                type: "message_thread",
                threadId,
                message,
            },
        };
    },
};

export const readThreadTool: RegisteredTool = {
    group: "peers",
    placement: "internal",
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
    group: "peers",
    placement: "internal",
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
    group: "peers",
    placement: "internal",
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

export const reportTool: RegisteredTool = {
    group: "peers",
    placement: "internal",
    effectType: "report_thread",
    permissionOperation: "extension.storage.write",
    agents: ["thread"],
    definition: {
        name: "report",
        description: REPORT_TOOL_DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {
                status: {
                    type: "string",
                    enum: [...REPORT_STATUSES],
                    description: "The thread's state: working, needs_you, ready_for_review or done.",
                },
                summary: {
                    type: "string",
                    description: "One line on where the thread stands or what it needs. At most 200 characters.",
                },
            },
            required: ["status", "summary"],
            additionalProperties: false,
        },
    },
    async execute(input) {
        return {
            kind: "effect",
            effect: {
                type: "report_thread",
                status: reportStatus(input.status),
                summary: summaryText(input.summary),
            },
        };
    },
};

function reportStatus(value: unknown): ThreadReportStatus {
    if (typeof value !== "string" || !(REPORT_STATUSES as readonly string[]).includes(value)) {
        throw new Error("status must be working, needs_you, ready_for_review or done.");
    }
    return value as ThreadReportStatus;
}

function summaryText(value: unknown): string {
    if (typeof value !== "string") throw new Error("summary must be a string.");
    const summary = value.trim().replace(/\s+/g, " ");
    const length = Array.from(summary).length;
    if (length < 1 || length > MAX_SUMMARY_CHARS) {
        throw new Error(`summary must be 1 to ${MAX_SUMMARY_CHARS} characters.`);
    }
    return summary;
}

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

import type { ArcExtensionApi } from "./extension.ts";

const ref = { type: "string", minLength: 1, description: "Task ID, short ID such as mbp-1, or older ID." };
const project = {
    anyOf: [{ type: "string" }, { type: "integer", minimum: 1 }],
    description: "Project: string '1' is a name; number 1 is a key. Omit for all projects.",
};

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_queue_list",
        description: "List one page of queued tasks in order, across projects by default.",
        inputSchema: {
            type: "object",
            properties: {
                project,
                limit: { type: "integer", minimum: 1, maximum: 25, default: 20, description: "Page size, default 20." },
                cursor: { type: "string", description: "The next_cursor from the previous page with the same project." },
            },
            additionalProperties: false,
        },
        permissionOperation: "data.read",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_queue_list", input, sessionId, signal);
        },
    });
    vera.tools.register({
        name: "arc_queue_add",
        description: "Append a task to the queue; an existing member keeps its position.",
        inputSchema: { type: "object", properties: { ref }, required: ["ref"], additionalProperties: false },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_queue_add", input, sessionId, signal);
        },
    });
    vera.tools.register({
        name: "arc_queue_remove",
        description: "Remove a task from the queue, without changing its status or priority.",
        inputSchema: { type: "object", properties: { ref }, required: ["ref"], additionalProperties: false },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_queue_remove", input, sessionId, signal);
        },
    });
    vera.tools.register({
        name: "arc_queue_move",
        description: "Move a queued task one position up or down; a project filter preserves other projects' slots.",
        inputSchema: {
            type: "object",
            properties: {
                ref,
                direction: { type: "string", enum: ["up", "down"] },
                project,
            },
            required: ["ref", "direction"],
            additionalProperties: false,
        },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_queue_move", input, sessionId, signal);
        },
    });
}

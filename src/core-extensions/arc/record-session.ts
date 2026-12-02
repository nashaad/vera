import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_record_session",
        description: "Link this session to a task for work without a change. Each change already links the session; retry here if linking failed. A synchronous subagent links its host-known resident parent.",
        inputSchema: {
            "type": "object",
            "properties": {
                "ref": {
                    "type": "string",
                    "description": "Full ID, short ID (mbp-1), or older ID."
                }
            },
            "required": [
                "ref"
            ],
            "additionalProperties": false
        },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_record_session", input, sessionId, signal);
        },
    });
}

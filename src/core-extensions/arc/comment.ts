import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_comment",
        description: "Add a comment to a task.",
        inputSchema: {
            "type": "object",
            "properties": {
                "ref": {
                    "type": "string",
                    "description": "Full ID, short ID (mbp-1), or older ID."
                },
                "body": {
                    "type": "string",
                    "description": "Nonempty comment text."
                },
                "comment_kind": {
                    "type": "string",
                    "enum": [
                        "decided",
                        "accepted",
                        "sent_back",
                        "finding",
                        "status"
                    ],
                    "description": "Optional category: decided, accepted, sent_back, finding, or status."
                }
            },
            "required": [
                "ref",
                "body"
            ],
            "additionalProperties": false
        },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_comment", input, sessionId, signal);
        },
    });
}

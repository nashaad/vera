import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_get",
        description: "Read a task and a chunk of its body. Continue with body_version and next_body_offset.",
        inputSchema: {
            "type": "object",
            "properties": {
                "ref": {
                    "type": "string",
                    "description": "Full ID, short ID (mbp-1), or older ID."
                },
                "body_offset": {
                    "type": "integer",
                    "minimum": 0,
                    "default": 0,
                    "description": "Body offset in Unicode characters. Defaults to 0."
                },
                "body_limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 8192,
                    "default": 4096,
                    "description": "Maximum body characters to return. Defaults to 4096; the maximum is 8192."
                },
                "body_version": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Expected body version. Required when body_offset is greater than 0."
                }
            },
            "required": [
                "ref"
            ],
            "additionalProperties": false,
            "allOf": [
                {
                    "if": {
                        "properties": {
                            "body_offset": {
                                "minimum": 1
                            }
                        },
                        "required": [
                            "body_offset"
                        ]
                    },
                    "then": {
                        "required": [
                            "body_version"
                        ]
                    }
                }
            ]
        },
        permissionOperation: "data.read",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_get", input, sessionId, signal);
        },
    });
}

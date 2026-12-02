import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_transition",
        description: "Change a task's workflow state. Starting with unfinished dependencies is refused; only the refusal shows them, up to five.",
        inputSchema: {
            "type": "object",
            "properties": {
                "ref": {
                    "type": "string",
                    "description": "Full ID, short ID (mbp-1), or older ID."
                },
                "transition": {
                    "type": "string",
                    "enum": [
                        "publish",
                        "breakdown",
                        "start",
                        "review",
                        "done",
                        "fail",
                        "release",
                        "block",
                        "unblock"
                    ],
                    "description": "publish: ready; breakdown: needs splitting; start: in progress; review: request review; done: finish; fail: mark failed; release: return to ready; block: mark blocked; unblock: return to ready."
                },
                "reason": {
                    "type": "string",
                    "description": "Reason for block, unblock, or fail. Other transitions do not accept a reason."
                }
            },
            "required": [
                "ref",
                "transition"
            ],
            "additionalProperties": false,
            "allOf": [
                {
                    "if": {
                        "required": [
                            "reason"
                        ]
                    },
                    "then": {
                        "properties": {
                            "transition": {
                                "enum": [
                                    "block",
                                    "unblock",
                                    "fail"
                                ]
                            }
                        }
                    }
                }
            ]
        },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_transition", input, sessionId, signal);
        },
    });
}

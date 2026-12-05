import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_list",
        description: "Find saved Arc tasks in the current place (this home's Arc location), most recently updated first.",
        inputSchema: {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Literal substring in title, body, topic, assignee, project name, ID, comment body or entry kind. ASCII case-insensitive."
                },
                "status": {
                    "type": "string",
                    "enum": [
                        "draft",
                        "needs_breakdown",
                        "ready",
                        "in_progress",
                        "blocked",
                        "review",
                        "done",
                        "failed"
                    ],
                    "description": "Return only tasks with this status."
                },
                "project": {
                    "anyOf": [
                        {
                            "type": "string"
                        },
                        {
                            "type": "integer",
                            "minimum": 1
                        }
                    ],
                    "description": "Project: string '1' is a name; number 1 is a key."
                },
                "epic": {
                    "anyOf": [
                        {
                            "type": "string"
                        },
                        {
                            "type": "integer",
                            "minimum": 1
                        },
                        {
                            "type": "null"
                        }
                    ],
                    "description": "Epic: string '1' is a name; number 1 is a key. Null selects tasks without an epic."
                },
                "parent": {
                    "type": [
                        "string",
                        "null"
                    ],
                    "description": "Parent task reference. Use null for top-level tasks."
                },
                "include_archived": {
                    "type": "boolean",
                    "default": false,
                    "description": "Include archived tasks."
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 25,
                    "default": 20,
                    "description": "Maximum summaries to return. Defaults to 20; the maximum is 25."
                },
                "cursor": {
                    "type": "string",
                    "description": "The next_cursor from a previous call with the same filters. Omit or leave blank for the first page."
                }
            },
            "required": [],
            "additionalProperties": false
        },
        permissionOperation: "data.read",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_list", input, sessionId, signal);
        },
    });
}

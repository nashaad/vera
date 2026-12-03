import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_create",
        description: "Create a saved Arc task or sub-task. New tasks start as drafts; use arc_task_transition to publish them.",
        inputSchema: {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 500,
                    "description": "Task title, up to 500 Unicode characters."
                },
                "body": {
                    "type": "string",
                    "description": "Task description or notes, up to 256 KiB in UTF-8."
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
                    "description": "Project: string '1' is a name; number 1 is a key. Without a project or epic, a top-level task uses Personal."
                },
                "epic": {
                    "anyOf": [
                        {
                            "type": "string"
                        },
                        {
                            "type": "integer",
                            "minimum": 1
                        }
                    ],
                    "description": "Epic: string '1' is a name; number 1 is a key. Moves task to the epic's project. Do not set on sub-tasks; they inherit the parent's."
                },
                "parent": {
                    "type": "string",
                    "description": "Top-level parent task's full ID, short ID such as mbp-1, or older ID."
                },
                "priority": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 5,
                    "default": 0,
                    "description": "Priority from 1 (highest) to 5 (lowest), or 0 for no priority."
                },
                "topic": {
                    "type": "string",
                    "maxLength": 200,
                    "description": "Topic used to group the task."
                },
                "assignee": {
                    "type": "string",
                    "maxLength": 200,
                    "description": "Assignee recorded on the task."
                },
                "due_at": {
                    "type": "string",
                    "description": "Due timestamp with a time and time zone, such as 2026-12-01T17:00:00Z."
                }
            },
            "required": [
                "title"
            ],
            "additionalProperties": false
        },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_create", input, sessionId, signal);
        },
    });
}

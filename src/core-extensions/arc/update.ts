import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_update",
        description: "Update a task's fields. Read its current body version before replacing its body.",
        inputSchema: {
            "type": "object",
            "properties": {
                "ref": {
                    "type": "string",
                    "description": "Full ID, short ID (mbp-1), or older ID."
                },
                "title": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 500,
                    "description": "Replacement title."
                },
                "body": {
                    "type": "string",
                    "description": "Replacement body. Pass base_version to avoid overwriting a newer body."
                },
                "base_version": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Required with body. The update fails if this body version has changed."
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
                    "description": "Epic: string '1' is a name; number 1 is a key; null clears it. Moves task to the epic's project. Do not set on sub-tasks; they inherit the parent's."
                },
                "parent": {
                    "type": [
                        "string",
                        "null"
                    ],
                    "description": "Parent task reference; null makes the task top-level."
                },
                "priority": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 5,
                    "description": "Priority from 1 (highest) to 5 (lowest), or 0 for no priority."
                },
                "topic": {
                    "type": [
                        "string",
                        "null"
                    ],
                    "maxLength": 200,
                    "description": "Replacement topic; null clears it."
                },
                "assignee": {
                    "type": [
                        "string",
                        "null"
                    ],
                    "maxLength": 200,
                    "description": "Replacement assignee; null clears it."
                },
                "due_at": {
                    "type": [
                        "string",
                        "null"
                    ],
                    "description": "Replacement due timestamp with a time and time zone; null clears it."
                }
            },
            "required": [
                "ref"
            ],
            "additionalProperties": false,
            "allOf": [
                {
                    "if": {
                        "required": [
                            "body"
                        ]
                    },
                    "then": {
                        "required": [
                            "base_version"
                        ]
                    }
                },
                {
                    "anyOf": [
                        {
                            "required": [
                                "title"
                            ]
                        },
                        {
                            "required": [
                                "body"
                            ]
                        },
                        {
                            "required": [
                                "project"
                            ]
                        },
                        {
                            "required": [
                                "epic"
                            ]
                        },
                        {
                            "required": [
                                "parent"
                            ]
                        },
                        {
                            "required": [
                                "priority"
                            ]
                        },
                        {
                            "required": [
                                "topic"
                            ]
                        },
                        {
                            "required": [
                                "assignee"
                            ]
                        },
                        {
                            "required": [
                                "due_at"
                            ]
                        }
                    ]
                }
            ]
        },
        permissionOperation: "data.write",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_update", input, sessionId, signal);
        },
    });
}

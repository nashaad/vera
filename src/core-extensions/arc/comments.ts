import type { ArcExtensionApi } from "./extension.ts";

export function register(vera: ArcExtensionApi): void {
    vera.tools.register({
        name: "arc_task_comments",
        description: "Read task comments and history in order, up to 20 entries and 8192 body characters per page. Continue a cut entry with the returned cursor and body offset.",
        inputSchema: {
            "type": "object",
            "properties": {
                "ref": {
                    "type": "string",
                    "description": "Full ID, short ID (mbp-1), or older ID."
                },
                "cursor": {
                    "type": "string",
                    "description": "The next_cursor from the previous page. Omit or leave blank for the first page."
                },
                "body_offset": {
                    "type": "integer",
                    "minimum": 0,
                    "default": 0,
                    "description": "Offset in Unicode characters for the first entry. Use next_body_offset to continue a cut entry. Defaults to 0."
                }
            },
            "required": [
                "ref"
            ],
            "additionalProperties": false
        },
        permissionOperation: "data.read",
        run({ input, sessionId, signal }) {
            return vera.arc.execute("arc_task_comments", input, sessionId, signal);
        },
    });
}

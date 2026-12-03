import { resolve } from "node:path";
import { sidebarFileTarget } from "../../src/help/sidebar-file-target.ts";
import type { ProvidedClientTool } from "../../src/host/client-tool-wire.ts";

export const sidebarTool: ProvidedClientTool = {
    definition: {
        name: "open_in_sidebar",
        description: "Open a local Markdown, source, or image file in a read-only tab in this terminal's sidebar.",
        inputSchema: {
            type: "object",
            properties: { path: { type: "string", minLength: 1, maxLength: 4096 } },
            required: ["path"], additionalProperties: false,
        },
    },
    permissionInputs: [{ field: "path", kind: "path", verb: "read" }],
    async run(input, context) {
        if (typeof input.path !== "string" || !input.path.trim() || input.path.length > 4096 || /[\x00-\x1f\x7f]/.test(input.path)) {
            return { output: "A local file path is required.", isError: true };
        }
        const opened = await context.show(sidebarFileTarget(resolve(context.workspace, input.path)));
        return opened ? { output: `Opened ${input.path} in the terminal sidebar.`, isError: false }
            : { output: "The terminal could not display the file.", isError: true };
    },
};

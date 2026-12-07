import { describe, expect, test } from "bun:test";
import { activate } from "../../src/core-extensions/arc/extension.ts";
import { includedExtensionConfigs } from "../../src/extensions/included.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";

interface ToolDefinition {
    name: string;
    description: string;
    inputSchema: {
        properties: Record<string, { description: string }>;
    };
}

function definitions(): ToolDefinition[] {
    const tools: ToolDefinition[] = [];
    activate({ tools: { register: (tool: ToolDefinition) => tools.push(tool) } } as never);
    return tools;
}

describe("Arc tool descriptions", () => {
    test("describes the place and task references in plain words", () => {
        const tools = definitions();
        expect(tools).toHaveLength(12);
        const list = tools.find(tool => tool.name === "arc_task_list")!;
        expect(list.description).toContain("place");
        expect(list.description).toContain("home");
        const get = tools.find(tool => tool.name === "arc_task_get")!;
        expect(get.inputSchema.properties.ref!.description).toContain("mbp-1");
        for (const tool of tools) {
            const text = JSON.stringify(tool).toLowerCase();
            expect(text).not.toContain("arc user task");
            expect(text).not.toContain("imported alias");
            expect(text).not.toContain("read json fields rather than echoing");
        }
    });

    test("keeps definitions under the byte budget", async () => {
        const extensions = includedExtensionConfigs([]).filter((entry) => entry.path.endsWith("/core-extensions/arc"));
        const registry = await startExtensionRegistry({ extensions });
        try {
            const tools = registry.tools();
            expect(tools).toHaveLength(12);
            const definitions = tools.map((tool) => tool.definition);
            const tasks = definitions.filter((definition) => definition.name.startsWith("arc_task_"));
            const queue = definitions.filter((definition) => definition.name.startsWith("arc_queue_"));
            expect(Buffer.byteLength(JSON.stringify(tasks))).toBeLessThan(8_000);
            expect(Buffer.byteLength(JSON.stringify(queue))).toBeLessThan(1_800);
        } finally {
            await registry.close();
        }
    });

    test("explains creation, search and numeric references", () => {
        const tools = definitions();
        const create = tools.find(tool => tool.name === "arc_task_create")!;
        expect(create.description).toContain("arc_task_transition");
        expect(create.inputSchema.properties.title!.description).toContain("500 Unicode characters");
        expect(create.inputSchema.properties.body!.description).toContain("256 KiB");
        const list = tools.find(tool => tool.name === "arc_task_list")!;
        expect(list.inputSchema.properties.query!.description).toContain("Literal substring");
        for (const name of ["arc_task_create", "arc_task_list", "arc_task_update"]) {
            const tool = tools.find(item => item.name === name)!;
            for (const field of ["project", "epic"]) {
                expect(tool.inputSchema.properties[field]!.description).toContain("string '1' is a name; number 1 is a key");
            }
        }
        const transition = tools.find(tool => tool.name === "arc_task_transition")!;
        expect(transition.description).toContain("only the refusal shows them, up to five");
    });

    test("explains priority, comments, transitions and subagent attribution", () => {
        const tools = definitions();
        for (const name of ["arc_task_create", "arc_task_update"]) {
            const priority = tools.find(tool => tool.name === name)!.inputSchema.properties.priority!.description;
            expect(priority).toContain("1 (highest)");
            expect(priority).toContain("5 (lowest)");
        }
        const comment = tools.find(tool => tool.name === "arc_task_comment")!;
        for (const kind of ["decided", "accepted", "sent_back", "finding", "status"]) {
            expect(comment.inputSchema.properties.comment_kind!.description).toContain(kind);
        }
        const transition = tools.find(tool => tool.name === "arc_task_transition")!;
        for (const action of ["publish", "breakdown", "start", "review", "done", "fail", "release", "block", "unblock"]) {
            expect(transition.inputSchema.properties.transition!.description).toContain(`${action}:`);
        }
        const record = tools.find(tool => tool.name === "arc_task_record_session")!;
        expect(record.description).toContain("Each change already links the session");
        expect(record.description).toContain("synchronous subagent links its host-known resident parent");
    });
});

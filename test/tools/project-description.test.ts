import { expect, test } from "bun:test";

import { COORDINATOR_AGENT } from "../../extensions/projects/agents.ts";
import { toolDefinitionsForCapabilities } from "../../src/tools/execute.ts";
import {
    readDescriptionTool,
    writeDescriptionTool,
} from "../../src/tools/project-description.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

const runtime = new ToolRuntime("/workspace");
const signal = new AbortController().signal;

const READ_DESCRIPTION = "Read this project's description: its goals, scope, budget and decisions. It returns the text and a version. Pass that version back as base_version when you write.";
const WRITE_DESCRIPTION = "Replace this project's description. Give the whole new text and the version you read it at. If the description changed since then, nothing is written: read it again and redo your change on the new text. Keep the sections Goals, Scope, Budget and Decisions.";

test("@core description tools match the exact definitions and are coordinator-only", () => {
    const coordinator = toolDefinitionsForCapabilities(
        ["read_description", "write_description"],
        false,
        [],
        "top_level",
        "coordinator",
    );
    const byName = new Map(coordinator.map((tool) => [tool.name, tool]));
    expect(byName.get("read_description")).toEqual({
        name: "read_description",
        description: READ_DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    });
    expect(byName.get("write_description")).toEqual({
        name: "write_description",
        description: WRITE_DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {
                text: {
                    type: "string",
                    description: "The whole new description, in markdown, up to 65536 bytes.",
                },
                base_version: {
                    type: "string",
                    description: "The version from read_description. Use \"oversized\" only when read_description says the file was too large to read.",
                },
            },
            required: ["text", "base_version"],
            additionalProperties: false,
        },
    });
    const thread = toolDefinitionsForCapabilities(
        ["read_description", "write_description"],
        false,
        [],
        "top_level",
        "thread",
    ).map((tool) => tool.name);
    expect(thread).not.toContain("read_description");
    expect(thread).not.toContain("write_description");
    const plain = toolDefinitionsForCapabilities(
        ["read_description", "write_description"],
    ).map((tool) => tool.name);
    expect(plain).not.toContain("read_description");
    expect(plain).not.toContain("write_description");
});

test("@core description tools use the two storage operations", () => {
    expect(readDescriptionTool.permissionOperation).toBe("extension.storage.read");
    expect(writeDescriptionTool.permissionOperation).toBe("extension.storage.write");
    expect(readDescriptionTool.agents).toEqual(["coordinator"]);
    expect(writeDescriptionTool.agents).toEqual(["coordinator"]);
});

test("@core description tools produce the host effects and reject missing fields", async () => {
    expect(await readDescriptionTool.execute({}, runtime, signal)).toEqual({
        kind: "effect",
        effect: { type: "read_description" },
    });
    expect(await writeDescriptionTool.execute({
        text: "## Goals\n\nship\n",
        base_version: "a".repeat(64),
    }, runtime, signal)).toEqual({
        kind: "effect",
        effect: {
            type: "write_description",
            text: "## Goals\n\nship\n",
            baseVersion: "a".repeat(64),
        },
    });
    await expect(writeDescriptionTool.execute({
        text: "## Goals\n\nship\n",
    }, runtime, signal)).rejects.toThrow("base_version must be a string.");
    await expect(writeDescriptionTool.execute({
        base_version: "a".repeat(64),
    }, runtime, signal)).rejects.toThrow("text must be a string.");
});

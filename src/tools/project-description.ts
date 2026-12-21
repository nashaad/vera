import type { RegisteredTool } from "./types.ts";

export const readDescriptionTool: RegisteredTool = {
    group: "peers",
    placement: "internal",
    effectType: "read_description",
    permissionOperation: "extension.storage.read",
    agents: ["coordinator"],
    definition: {
        name: "read_description",
        description: "Read this project's description: its goals, scope, budget and decisions. It returns the text and a version. Pass that version back as base_version when you write.",
        inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
    async execute() {
        return { kind: "effect", effect: { type: "read_description" } };
    },
};

export const writeDescriptionTool: RegisteredTool = {
    group: "peers",
    placement: "internal",
    effectType: "write_description",
    permissionOperation: "extension.storage.write",
    agents: ["coordinator"],
    definition: {
        name: "write_description",
        description: "Replace this project's description. Give the whole new text and the version you read it at. If the description changed since then, nothing is written: read it again and redo your change on the new text. Keep the sections Goals, Scope, Budget and Decisions.",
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
    },
    async execute(input) {
        if (typeof input.text !== "string") throw new Error("text must be a string.");
        if (typeof input.base_version !== "string") throw new Error("base_version must be a string.");
        return {
            kind: "effect",
            effect: {
                type: "write_description",
                text: input.text,
                baseVersion: input.base_version,
            },
        };
    },
};

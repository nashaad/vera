import type { PermissionInputSpec, RegisteredToolDefinition } from "../tools/types.ts";

export interface ClientToolResult {
    readonly output: string;
    readonly isError: boolean;
}

export interface ClientToolCall {
    readonly type: "client_tool_call";
    readonly request_id: string;
    readonly name: string;
    readonly input: Readonly<Record<string, unknown>>;
}

export interface ClientToolReply extends ClientToolResult {
    readonly type: "client_tool_reply";
    readonly request_id: string;
}

export interface ProvidedClientTool extends RegisteredToolDefinition {
    run(input: Readonly<Record<string, unknown>>, context: {
        readonly workspace: string;
        show(target: string): Promise<boolean>;
    }): Promise<ClientToolResult>;
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseClientTools(value: unknown): RegisteredToolDefinition[] | undefined {
    if (!Array.isArray(value) || value.length > 32 || JSON.stringify(value).length > 65536) return undefined;
    const tools: RegisteredToolDefinition[] = [];
    const names = new Set<string>();
    for (const item of value) {
        if (!record(item) || !record(item.definition)) return undefined;
        const { name, description, inputSchema } = item.definition;
        if (typeof name !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) || names.has(name)
            || typeof description !== "string" || description.length > 4096
            || !record(inputSchema) || inputSchema.type !== "object") return undefined;
        const permissionInputs: PermissionInputSpec[] = [];
        if (item.permissionInputs !== undefined) {
            if (!Array.isArray(item.permissionInputs) || item.permissionInputs.length > 32) return undefined;
            for (const spec of item.permissionInputs) {
                if (!record(spec) || typeof spec.field !== "string" || !record(inputSchema.properties)
                    || !Object.hasOwn(inputSchema.properties, spec.field)
                    || (spec.kind !== "path" && spec.kind !== "url")
                    || (spec.verb !== "read" && spec.verb !== "write" && spec.verb !== "delete")) return undefined;
                const property = inputSchema.properties[spec.field];
                if (!record(property) || property.type !== "string") return undefined;
                permissionInputs.push({ field: spec.field, kind: spec.kind, verb: spec.verb });
            }
        }
        names.add(name);
        tools.push({ definition: { name, description, inputSchema }, permissionInputs });
    }
    return tools;
}

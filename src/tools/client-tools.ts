import type { RegisteredTool, RegisteredToolDefinition, ToolOutput } from "./types.ts";
import { isBuiltInToolName } from "./execute.ts";

export interface ClientToolServices {
    list(owner: string): Promise<readonly RegisteredToolDefinition[]>;
    run(owner: string, name: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<ToolOutput>;
}

export async function toolsForSubmittingClient(
    shared: readonly RegisteredTool[],
    services: ClientToolServices | undefined,
    owner: string | undefined,
): Promise<readonly RegisteredTool[]> {
    if (!services || !owner) return shared;
    const names = new Set(shared.map((tool) => tool.definition.name));
    const tools = [...shared];
    for (const descriptor of await services.list(owner)) {
        const name = descriptor.definition.name;
        if (isBuiltInToolName(name) || names.has(name)) continue;
        names.add(name);
        tools.push({
            ...descriptor,
            execute: (input, _runtime, signal) => services.run(owner, name, input, signal),
        });
    }
    return tools;
}

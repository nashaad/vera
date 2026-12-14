import type { ExtensionCommandDescriptor, ExtensionCommandResult } from "../../extensions/commands.ts";
import { replaceToolDescription } from "../../extensions/registry.ts";
import type { ExtensionRegisteredTool, ExtensionRegistry } from "../../extensions/registry.ts";
import { ToolRuntime } from "../../tools/runtime.ts";
import type { RegisteredTool, ToolExecutionResult } from "../../tools/types.ts";
import type { ControlChannel } from "./control.ts";
import { arcSessionUnavailable } from "../arc-session-tools.ts";

export const HOST_EXTENSION_IDS: ReadonlySet<string> = new Set(["vera.mcp", "vera.builtin-browser", "vera.arc"]);

export interface CatalogTool {
    readonly extensionId: string;
    readonly tool: Omit<RegisteredTool, "execute">;
}

export interface ExtensionCatalog {
    readonly extensionOrder: readonly string[];
    readonly toolCatalog: readonly CatalogTool[];
    readonly commandCatalog: readonly ExtensionCommandDescriptor[];
}

export interface WorkerExtensionServices {
    readonly catalog: ExtensionCatalog;
    readonly tools: readonly ExtensionRegisteredTool[];
    invokeCommand(
        name: string, argumentsText: string, workspace: string, signal: AbortSignal,
        sessionId?: string, sessionPath?: string,
    ): Promise<ExtensionCommandResult>;
}

export function buildExtensionCatalog(registry: ExtensionRegistry): ExtensionCatalog {
    return {
        extensionOrder: registry.extensionIds(),
        toolCatalog: registry.toolsByExtension()
            .filter(({ extensionId }) => HOST_EXTENSION_IDS.has(extensionId))
            .map(({ extensionId, tool }) => ({ extensionId, tool: toolMetadata(tool) })),
        commandCatalog: registry.commands().filter((command) => HOST_EXTENSION_IDS.has(command.source)),
    };
}

/**
 * Applies a host-owned tool description change to a catalog in place. The
 * bootstrap catalog is serialized to each worker when it connects, so a worker
 * started after the change reads the new text.
 */
export function setCatalogToolDescription(
    catalog: ExtensionCatalog,
    extensionId: string,
    name: string,
    description: string,
): boolean {
    const entry = catalog.toolCatalog.find(({ extensionId: id, tool }) =>
        id === extensionId && tool.definition.name === name);
    if (entry === undefined) return false;
    const next = description.trim();
    if (next.length === 0) return false;
    if (entry.tool.definition.description !== next) {
        replaceToolDescription(entry.tool, next);
    }
    return true;
}

export function remoteExtensions(peer: ControlChannel, catalog: ExtensionCatalog): WorkerExtensionServices {
    return {
        catalog,
        tools: catalog.toolCatalog.map(({ extensionId, tool }) => ({
            extensionId,
            tool: {
                ...tool,
                execute: async (input, context, signal) => {
                    const toolOptions = context.toolOptions;
                    const requestContext = {
                        workspace: context.workspace,
                        isSubagent: context.isSubagent,
                        ...(toolOptions === undefined ? {} : { toolOptions }),
                        ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
                    };
                    const result = await peer.request<ToolExecutionResult & { ownershipRefused?: true }>(
                        "extension.executeTool",
                        [tool.definition.name, input, requestContext],
                        signal,
                    );
                    if (!("ownershipRefused" in result)) return result;
                    const { ownershipRefused: _ignored, ...safeResult } = result;
                    return safeResult;
                },
            },
        })),
        invokeCommand: (name, argumentsText, workspace, signal, sessionId, sessionPath) =>
            peer.request("extension.invokeCommand", [name, argumentsText, workspace, sessionId, sessionPath], signal),
    };
}

export function orderByExtension<T>(
    order: readonly string[], values: readonly T[], owner: (value: T) => string,
): T[] {
    const positions = new Map(order.map((id, index) => [id, index]));
    return [...values].sort((left, right) =>
        (positions.get(owner(left)) ?? order.length) - (positions.get(owner(right)) ?? order.length));
}

export async function serveWorkerExtensionRequest(
    registry: ExtensionRegistry,
    method: string,
    args: readonly unknown[],
    signal: AbortSignal,
    ownsSession: (id: string) => boolean | Promise<boolean>,
): Promise<unknown> {
    const arcTool = method === "extension.executeTool" && registry.toolsByExtension().some(({ extensionId, tool }) =>
        extensionId === "vera.arc" && tool.definition.name === args[0]);
    if (arcTool) {
        const context = args[2];
        if (!record(context) || typeof context.workspace !== "string" || typeof context.isSubagent !== "boolean"
            || (context.sessionId !== undefined && typeof context.sessionId !== "string")) {
            throw new Error("Invalid extension tool request");
        }
        if (typeof context.sessionId !== "string" || !await ownsSession(context.sessionId)) {
            return arcSessionUnavailable();
        }
        return await serveExtensionRequest(registry, method, [args[0], args[1], {
            workspace: context.workspace,
            isSubagent: context.isSubagent,
            sessionId: context.sessionId,
        }], signal);
    }
    return serveExtensionRequest(registry, method, args, signal);
}

export async function serveExtensionRequest(
    registry: ExtensionRegistry, method: string, args: readonly unknown[], signal: AbortSignal,
): Promise<unknown> {
    if (method === "extension.executeTool") {
        const [name, input, context] = args;
        if (typeof name !== "string" || !record(input) || !record(context)
            || typeof context.workspace !== "string" || typeof context.isSubagent !== "boolean"
            || (context.toolOptions !== undefined && !record(context.toolOptions))
            || (context.sessionId !== undefined && typeof context.sessionId !== "string")) {
            throw new Error("Invalid extension tool request");
        }
        const registered = registry.toolsByExtension().find(({ extensionId, tool }) =>
            HOST_EXTENSION_IDS.has(extensionId) && tool.definition.name === name);
        if (registered === undefined) throw new Error("Host extension tool is unavailable");
        const runtime = new ToolRuntime(context.workspace, undefined, undefined, undefined, undefined, undefined, context.isSubagent);
        const requestOptions = context.toolOptions as Readonly<Record<string, unknown>> | undefined;
        if (requestOptions !== undefined) runtime.readToolOptions = () => requestOptions;
        runtime.sessionId = context.sessionId as string | undefined;
        try { return await registered.tool.execute(input, runtime, signal); }
        finally { await runtime.close(); }
    }
    if (method === "extension.invokeCommand") {
        const [name, argumentsText, workspace, sessionId, sessionPath] = args;
        if (typeof name !== "string" || typeof argumentsText !== "string" || typeof workspace !== "string"
            || (sessionId !== undefined && typeof sessionId !== "string")
            || (sessionPath !== undefined && typeof sessionPath !== "string")) {
            throw new Error("Invalid extension command request");
        }
        const command = registry.commands().find((entry) =>
            HOST_EXTENSION_IDS.has(entry.source) && entry.name === name);
        if (command === undefined) throw new Error("Host extension command is unavailable");
        return await registry.invokeCommand(name, argumentsText, workspace, signal, sessionId, sessionPath);
    }
    throw new Error("Unknown extension control request");
}

function toolMetadata(tool: RegisteredTool): Omit<RegisteredTool, "execute"> {
    return {
        definition: tool.definition,
        ...(tool.invocation === undefined ? {} : { invocation: tool.invocation }),
        ...(tool.agents === undefined ? {} : { agents: tool.agents }),
        ...(tool.parallel === undefined ? {} : { parallel: tool.parallel }),
        ...(tool.effectType === undefined ? {} : { effectType: tool.effectType }),
        ...(tool.permissionOperation === undefined ? {} : { permissionOperation: tool.permissionOperation }),
        ...(tool.requiresUserInteraction === undefined ? {} : { requiresUserInteraction: tool.requiresUserInteraction }),
        ...(tool.permissionInputs === undefined ? {} : { permissionInputs: tool.permissionInputs }),
        ...(tool.commandInput === undefined ? {} : { commandInput: tool.commandInput }),
        ...(tool.enabledByDefault === undefined ? {} : { enabledByDefault: tool.enabledByDefault }),
    };
}

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

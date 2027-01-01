import { stat } from "node:fs/promises";

import type {
    ModelTool,
    ToolCallContent,
    ToolResultMessage,
    ToolResultSource,
} from "../model/types.ts";
import { TOOL_RESULT_VERBATIM_FLOOR_BYTES } from "../model/types.ts";
import { airlockConfigFromToolOptions, airlockUnreadableMessage } from "../config/airlock.ts";
import { bashTool } from "./bash.ts";
import { processTool } from "./process.ts";
import { editTool } from "./edit.ts";
import { readTool, writeTool } from "./files.ts";
import { grepTool } from "./grep.ts";
import { listTool } from "./list.ts";
import type { ToolRuntime } from "./runtime.ts";
import { subagentTool } from "./subagent.ts";
import { askUserTool } from "./ask-user.ts";
import { CALL_TOOL, keepsWholeResult, LOAD_TOOLS } from "./on-demand.ts";
import type {
    PermissionInputSpec,
    RegisteredTool,
    ToolEffect,
    ToolExecutionResult,
    ToolOutput,
} from "./types.ts";
import { toolOpenToAgent } from "./agent-scope.ts";
import { sessionOffReason, toolRequirementsMet, type ToolOfferConditions } from "./availability.ts";
import { asyncSubagentTool } from "./async-subagent.ts";
import { messageSubagentTool } from "./message-subagent.ts";
import { closeSubagentTool } from "./close-subagent.ts";
import { notifyParentTool } from "./notify-parent.ts";
import {
    closeThreadTool,
    messageThreadTool,
    readThreadTool,
    reportTool,
    startThreadTool,
    threadStatusTool,
} from "./project-threads.ts";
import { readDescriptionTool, writeDescriptionTool } from "./project-description.ts";
import { webFetchTool } from "./web-fetch-tool.ts";
import { webDownloadTool } from "./web-download.ts";
import { catalogSearchTool } from "./catalog-search.ts";
import { poolAddTool } from "./pool-add.ts";
import { agentRosterTool } from "./agent-roster.ts";
import { agentSendTool } from "./agent-send.ts";
import { agentInboxTool } from "./agent-inbox.ts";
import {
    answerSubagentTool,
    askParentTool,
    interruptSubagentTool,
    listSubagentsTool,
    readSubagentTool,
} from "./subagent-control.ts";
import { MEMORY_ENABLED } from "../engine/memory.ts";
import { memoryWriteTool } from "./memory-write.ts";
import {
    limitToolResult,
    type ToolResultSpill,
    type ToolResultTruncation,
} from "./tool-result-limit.ts";
import { loadSecrets, redactPresentation, redactSecrets } from "./home-secrets.ts";

const ordinaryTools: readonly RegisteredTool[] = [
    bashTool,
    processTool,
    readTool,
    writeTool,
    editTool,
    grepTool,
    listTool,
    webFetchTool,
    webDownloadTool,
    catalogSearchTool,
    ...(MEMORY_ENABLED ? [memoryWriteTool] : []),
];
const registeredTools: readonly RegisteredTool[] = [
    ...ordinaryTools,
    askUserTool,
    startThreadTool,
    messageThreadTool,
    readThreadTool,
    threadStatusTool,
    closeThreadTool,
    reportTool,
    readDescriptionTool,
    writeDescriptionTool,
    subagentTool,
    asyncSubagentTool,
    messageSubagentTool,
    closeSubagentTool,
    notifyParentTool,
    poolAddTool,
    agentRosterTool,
    agentSendTool,
    agentInboxTool,
    listSubagentsTool,
    readSubagentTool,
    interruptSubagentTool,
    answerSubagentTool,
    askParentTool,
];
for (const tool of registeredTools) {
    assertValidPermissionInputs(tool);
}
const toolRegistry = new Map(
    registeredTools.map((tool) => [tool.definition.name, tool] as const),
);
const hostToolNames = new Set(["skill_script", LOAD_TOOLS, CALL_TOOL]);
const workingFolderTools = new Set([
    "bash",
    "read",
    "list",
    "grep",
    "write",
    "edit",
]);
const MAX_UNKNOWN_ARGUMENT_NAMES = 5;
const MAX_ACCEPTED_ARGUMENT_NAMES = 12;
const MAX_ECHOED_ARGUMENT_NAME_CHARS = 40;

export function isBuiltInToolName(name: string): boolean {
    return toolRegistry.has(name) || hostToolNames.has(name);
}

function toolFor(
    name: string,
    extensionTools: readonly RegisteredTool[] = [],
): RegisteredTool | undefined {
    return toolRegistry.get(name)
        ?? extensionTools.find((tool) => tool.definition.name === name);
}

export function toolPermissionInputs(
    name: string,
    extensionTools: readonly RegisteredTool[] = [],
): readonly PermissionInputSpec[] | undefined {
    return toolFor(name, extensionTools)?.permissionInputs;
}

export function toolPermissionOperation(
    name: string,
    extensionTools: readonly RegisteredTool[] = [],
): string | undefined {
    return toolFor(name, extensionTools)?.permissionOperation;
}

export function toolCommandInput(
    name: string,
    extensionTools: readonly RegisteredTool[] = [],
): string | undefined {
    return toolFor(name, extensionTools)?.commandInput;
}

function assertValidPermissionInputs(tool: RegisteredTool): void {
    const properties = inputSchemaProperties(tool.definition.inputSchema);
    for (const spec of tool.permissionInputs ?? []) {
        const property = properties?.[spec.field];
        if (
            typeof property !== "object"
            || property === null
            || (property as Record<string, unknown>).type !== "string"
        ) {
            throw new Error(
                `Tool ${tool.definition.name} declares permission input `
                    + `"${spec.field}" that is not a string field in its `
                    + "input schema",
            );
        }
    }
}

function inputSchemaProperties(
    schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
    const properties = schema.properties;
    return typeof properties === "object" && properties !== null
        ? properties as Readonly<Record<string, unknown>>
        : undefined;
}

export function toolDefinitionsForCapabilities(
    enabledEffects: readonly ToolEffect["type"][],
    enableUserInteraction = false,
    extensionTools: readonly RegisteredTool[] = [],
    invocation: ToolRuntime["invocation"] = "top_level",
    agentName?: string,
    agentTools?: readonly string[],
    unavailable?: ReadonlySet<string>,
): readonly ModelTool[] {
    const conditions: ToolOfferConditions = {
        enabledEffects: new Set(enabledEffects),
        userCanAnswer: enableUserInteraction,
        invocation,
        agentName,
        agentTools,
        unavailable,
    };
    return [...registeredTools, ...extensionTools]
        .filter((tool) => sessionOffReason(tool, conditions) === undefined)
        .map((tool) => tool.definition);
}

export function builtInTools(): readonly RegisteredTool[] {
    return registeredTools;
}

/** Every tool a session could offer: the built-in tools, then the extension tools. */
export function offerableTools(extensionTools: readonly RegisteredTool[]): readonly RegisteredTool[] {
    return [...registeredTools, ...extensionTools];
}

export function toolMayRunInParallel(
    name: string,
    extensionTools: readonly RegisteredTool[] = [],
): boolean {
    return toolFor(name, extensionTools)?.parallel === true;
}

export async function executeToolCall(
    toolCall: ToolCallContent,
    runtime: ToolRuntime,
    signal: AbortSignal = new AbortController().signal,
): Promise<ToolResultMessage> {
    const execution = await executeToolHandler(toolCall, runtime, signal);
    const output = execution.kind === "output"
        ? execution
        : execution.kind === "interaction"
            ? errorOutput("User interaction is not enabled in this agent")
            : errorOutput("Tool effects are not enabled in this agent");
    return (await boundToolResult(
        toolCall,
        withIgnoredArgumentsNote(toolCall, output),
    )).result;
}

export interface BoundToolResult {
    readonly result: ToolResultMessage;
    readonly truncation?: ToolResultTruncation;
}

export async function boundToolResult(
    toolCall: ToolCallContent,
    unredacted: ToolOutput,
    spill?: ToolResultSpill,
    ceilingBytes?: number,
    maxRenderedBytes?: number,
): Promise<BoundToolResult> {
    // Before any cut or spill, so neither can carry part of a value.
    const output = redactOutput(unredacted);
    if (keepsWholeResult(toolCall.name)) return { result: toolResultMessage(toolCall, output) };
    const originalBytes = Buffer.byteLength(output.output, "utf8");
    const limited = await limitToolResult(output.output, {
        toolName: toolCall.name,
        ...(spill === undefined ? {} : { spill }),
        ...(ceilingBytes === undefined ? {} : { ceilingBytes }),
        ...(maxRenderedBytes === undefined ? {} : { maxRenderedBytes }),
    });
    let spillPath = limited.truncation?.spillPath;
    if (
        originalBytes > TOOL_RESULT_VERBATIM_FLOOR_BYTES
        && spillPath === undefined
        && spill !== undefined
        && limited.truncation === undefined
    ) {
        spillPath = await spill.write(toolCall.name, output.output);
    }
    const source: ToolResultSource | undefined =
        originalBytes > TOOL_RESULT_VERBATIM_FLOOR_BYTES
        && spillPath !== undefined
        ? { originalBytes, spillPath }
        : undefined;
    const result = toolResultMessage(
        toolCall,
        limited.truncation === undefined
            ? output
            : { ...output, output: limited.text },
        source,
    );
    return limited.truncation === undefined
        ? { result }
        : { result, truncation: limited.truncation };
}

function redactOutput(output: ToolOutput): ToolOutput {
    return {
        ...output,
        output: redactSecrets(output.output),
        ...(output.presentation === undefined
            ? {}
            : { presentation: redactPresentation(output.presentation) }),
    };
}

// Airlock is on when config says so; the setting is read live per call.
async function airlockFromOptions(
    runtime: ToolRuntime,
): Promise<import("../airlock/tools.ts").AirlockToolContext | undefined> {
    const config = airlockConfigFromToolOptions(runtime.toolOptions);
    if (config === undefined) return undefined;
    const { airlockToolContext } = await import("../airlock/manager.ts");
    return airlockToolContext(runtime.workspace, config);
}

export async function executeToolHandler(
    toolCall: ToolCallContent,
    runtime: ToolRuntime,
    signal: AbortSignal,
    extensionTools: readonly RegisteredTool[] = [],
    unavailable?: ReadonlySet<string>,
): Promise<ToolExecutionResult> {
    const tool = toolFor(toolCall.name, extensionTools);
    if (tool === undefined) {
        return errorOutput(`Unknown tool: ${toolCall.name}`);
    }
    const withNote = (result: ToolExecutionResult): ToolExecutionResult =>
        ignoredArgumentsResult(tool, toolCall.input, result);
    if (unavailable?.has(toolCall.name) === true) {
        return withNote(errorOutput(
            `The ${toolCall.name} tool is not available in this session.`,
        ));
    }
    if (tool.invocation === "top_level" && runtime.invocation !== "top_level") {
        return withNote(errorOutput(
            `The ${toolCall.name} tool is available only to top-level sessions.`,
        ));
    }
    if (!toolOpenToAgent(tool, runtime.agentName)) {
        return withNote(errorOutput(
            `The agent you are wearing does not offer the ${toolCall.name} tool.`,
        ));
    }
    if (
        runtime.allowedTools !== undefined
        && (!runtime.allowedTools.includes(toolCall.name)
            || !toolRequirementsMet(tool, runtime.allowedTools))
    ) {
        return withNote(errorOutput(
            `The agent you are wearing does not offer the ${toolCall.name} tool.`,
        ));
    }

    try {
        signal.throwIfAborted();
        const unreadable = runtime.toolOptions.airlockUnreadable;
        if (typeof unreadable === "string") {
            return withNote(errorOutput(airlockUnreadableMessage(unreadable)));
        }
        const airlock = runtime.airlock ?? await airlockFromOptions(runtime);
        // A command may remove or replace a value that it also prints.
        loadSecrets();
        // A tool that may not run in parallel owns the runtime for its call, so
        // the command it starts can be logged with this call's id.
        const serial = tool.parallel !== true;
        const previous = runtime.currentToolCallId;
        if (serial) runtime.currentToolCallId = toolCall.id;
        try {
            if (airlock !== undefined) {
                const { routeAirlockTool } = await import("../airlock/tools.ts");
                const routed = await routeAirlockTool(tool, toolCall.input, runtime, airlock, signal);
                if (routed !== undefined) return withNote(routed);
            }
            return withNote(await tool.execute(toolCall.input, runtime, signal));
        } finally {
            if (serial && runtime.currentToolCallId === toolCall.id) runtime.currentToolCallId = previous;
        }
    } catch (error) {
        return withNote(errorOutput(
            await toolFailureMessage(error, toolCall.name, runtime.workspace),
        ));
    }
}

export function withIgnoredArgumentsNote(
    toolCall: ToolCallContent,
    output: ToolOutput,
    extensionTools: readonly RegisteredTool[] = [],
): ToolOutput {
    const tool = toolFor(toolCall.name, extensionTools);
    return tool === undefined
        ? output
        : ignoredArgumentsResult(tool, toolCall.input, output) as ToolOutput;
}

function ignoredArgumentsResult(
    tool: RegisteredTool,
    input: Readonly<Record<string, unknown>>,
    result: ToolExecutionResult,
): ToolExecutionResult {
    if (result.kind !== "output") return result;
    const note = ignoredArgumentsNote(tool, input);
    return note === undefined ? result : appendNote(result, note);
}

function ignoredArgumentsNote(
    tool: RegisteredTool,
    input: Readonly<Record<string, unknown>>,
): string | undefined {
    const schema = tool.definition.inputSchema;
    if (schema.additionalProperties !== false) return undefined;
    const properties = inputSchemaProperties(schema);
    const accepted = properties === undefined ? [] : Object.keys(properties);
    const known = new Set(accepted);
    const unknown = Object.keys(input).filter((name) => !known.has(name));
    if (unknown.length === 0) return undefined;
    const label = unknown.length === 1 ? "argument" : "arguments";
    const acceptedText = accepted.length === 0
        ? `${tool.definition.name} accepts no arguments`
        : `${tool.definition.name} accepts: `
            + formatArgumentNames(accepted, MAX_ACCEPTED_ARGUMENT_NAMES);
    return `Ignored unknown ${label}: `
        + `${formatArgumentNames(unknown, MAX_UNKNOWN_ARGUMENT_NAMES)}. `
        + acceptedText;
}

function formatArgumentNames(names: readonly string[], maxNames: number): string {
    const shown = names.slice(0, maxNames).map(echoedArgumentName);
    if (names.length > maxNames) shown.push("…");
    return shown.join(", ");
}

function echoedArgumentName(name: string): string {
    const escaped = JSON.stringify(name).slice(1, -1);
    const chars = Array.from(escaped);
    if (chars.length <= MAX_ECHOED_ARGUMENT_NAME_CHARS) return escaped;
    return `${chars.slice(0, MAX_ECHOED_ARGUMENT_NAME_CHARS - 1).join("")}…`;
}

function appendNote(output: ToolOutput, note: string): ToolOutput {
    if (output.output === note || output.output.endsWith(`\n${note}`)) return output;
    const text = output.output.length === 0 || output.output.endsWith("\n")
        ? `${output.output}${note}`
        : `${output.output}\n${note}`;
    return { ...output, output: text };
}

// Runs only after a failure, so a tool call that succeeds costs no extra stat.
async function toolFailureMessage(
    error: unknown,
    toolName: string,
    workspace: string,
): Promise<string> {
    const message = error instanceof Error ? error.message : String(error);
    if (
        !workingFolderTools.has(toolName)
        || !(error instanceof Error)
        || (error as NodeJS.ErrnoException).code !== "ENOENT"
    ) {
        return message;
    }
    try {
        await stat(workspace);
        return message;
    } catch (statError) {
        return (statError as NodeJS.ErrnoException).code === "ENOENT"
            ? `The working folder ${workspace} does not exist.`
            : message;
    }
}

export function toolResultMessage(
    toolCall: ToolCallContent,
    result: ToolOutput,
    toolResultSource?: ToolResultSource,
): ToolResultMessage {
    return {
        role: "tool_result",
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        content: [{ type: "text", text: result.output }],
        isError: result.isError,
        ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
        ...(result.processId === undefined
            ? {}
            : { processId: result.processId }),
        ...(result.presentation === undefined
            ? {}
            : { presentation: result.presentation }),
        ...(toolResultSource === undefined ? {} : { toolResultSource }),
    };
}

function errorOutput(output: string): ToolOutput {
    return { kind: "output", output, isError: true };
}

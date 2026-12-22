/**
 * Tool groups set to "on_demand": their tools stay out of the tool list until
 * the session asks for them. The text the model reads here is fixed wording.
 */
import type { ModelMessage, ModelTool, ToolCallContent } from "../model/types.ts";
import { argumentsProblem } from "./argument-check.ts";
import { toolLoadingGroup, type ToolLoadingEntries } from "./tool-loading.ts";
import type { RegisteredTool, ToolOutput } from "./types.ts";

export const LOAD_TOOLS = "load_tools";
export const CALL_TOOL = "call_tool";

/** Loaded definitions stay whole: no ceiling, no spill, and no trimming of history. */
export function keepsWholeResult(toolName: string): boolean {
    return toolName === LOAD_TOOLS;
}

/** A session's on-demand tools: tool name to the setting key of its group. */
export type OnDemandTools = ReadonlyMap<string, string>;

interface GroupLine {
    readonly name: string;
    readonly line: string;
}

// The only built-in and extension groups that can be on demand, in index order.
const GROUP_LINES: Readonly<Record<string, GroupLine>> = {
    "vera.arc": { name: "arc", line: "find, create, update and comment on the user's saved tasks, and manage the task queue" },
    "vera.artifacts": { name: "artifacts", line: "read, write and edit documents saved with this session, and handle the user's comments on them" },
    peers: { name: "peers", line: "find and message other Vera sessions in this workspace, and read messages from them" },
    models: { name: "models", line: "search the model catalog and add models to the pool" },
    "vera.feedback": { name: "feedback", line: "file a bug report or feature request about Vera" },
};

const THREAD_TOOLS: ReadonlySet<string> = new Set([
    "start_thread", "message_thread", "read_thread", "thread_status", "close_thread", "report",
    "read_description", "write_description",
]);
const THREAD_SUFFIX = ", and work with this project's threads and description";

const MCP_PREFIX = "mcp:";
const MCP_NAMES_SHOWN = 8;
const MCP_NAME_MAX_CHARS = 64;

export function canBeOnDemandGroup(key: string): boolean {
    return Object.hasOwn(GROUP_LINES, key) || key.startsWith(MCP_PREFIX);
}

export function canBeOnDemandTool(tool: RegisteredTool): boolean {
    const group = toolLoadingGroup(tool);
    return group !== undefined && canBeOnDemandGroup(group);
}

/** A tool's own entry wins over its group's. An "on_demand" entry elsewhere acts as "always". */
export function onDemandTools(
    sessionTools: readonly RegisteredTool[],
    toolLoading: ToolLoadingEntries | undefined,
): OnDemandTools {
    const held = new Map<string, string>();
    if (toolLoading === undefined) return held;
    for (const tool of sessionTools) {
        const name = tool.definition.name;
        const group = toolLoadingGroup(tool);
        if (group === undefined || !canBeOnDemandGroup(group)) continue;
        const entry = Object.hasOwn(toolLoading.tools, name)
            ? toolLoading.tools[name]
            : Object.hasOwn(toolLoading.groups, group) ? toolLoading.groups[group] : undefined;
        if (entry === "on_demand") held.set(name, group);
    }
    return held;
}

/** One on-demand group and the tools of it that a turn would otherwise list. */
export interface HeldGroup {
    readonly key: string;
    readonly name: string;
    readonly tools: readonly ModelTool[];
}

/** Built-in and extension groups in the table's order, then MCP servers by name. */
export function heldGroups(
    offered: readonly ModelTool[],
    held: OnDemandTools,
    agentTools: readonly string[] | undefined,
): readonly HeldGroup[] {
    const byKey = new Map<string, ModelTool[]>();
    for (const tool of offered) {
        const key = held.get(tool.name);
        // An agent that names a tool gets it in full.
        if (key === undefined || agentTools?.includes(tool.name) === true) continue;
        const tools = byKey.get(key);
        if (tools === undefined) byKey.set(key, [tool]);
        else tools.push(tool);
    }
    const listed = Object.keys(GROUP_LINES).filter((key) => byKey.has(key));
    const servers = [...byKey.keys()].filter((key) => key.startsWith(MCP_PREFIX)).sort();
    return [...listed, ...servers].map((key) => ({ key, name: groupName(key), tools: byKey.get(key)! }));
}

function groupName(key: string): string {
    return GROUP_LINES[key]?.name ?? oneLine(key.slice(MCP_PREFIX.length));
}

// Server and tool names come from outside, so each is kept short and on one line.
function oneLine(text: string): string {
    return text.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, MCP_NAME_MAX_CHARS);
}

function indexLine(group: HeldGroup): string {
    const approved = GROUP_LINES[group.key];
    if (approved !== undefined) {
        const threads = group.key === "peers" && group.tools.some((tool) => THREAD_TOOLS.has(tool.name));
        return `- ${approved.name}: ${approved.line}${threads ? THREAD_SUFFIX : ""}`;
    }
    const shown = group.tools.slice(0, MCP_NAMES_SHOWN).map((tool) => oneLine(tool.name)).join(", ");
    const more = group.tools.length - MCP_NAMES_SHOWN;
    return `- ${group.name}: tools from the ${group.name} MCP server: ${shown}${more > 0 ? ` and ${more} more` : ""}`;
}

function loadDescription(groups: readonly HeldGroup[]): string {
    return [
        "Load a group of tools so you can use them. These groups are available to you but their tools are not listed yet:",
        "",
        ...groups.map(indexLine),
        "",
        "When a request may need one of these, load the group without asking the user. Check this list before you say you cannot do something. A loaded group stays loaded for the rest of the session.",
    ].join("\n");
}

const CALL_DESCRIPTION = "Run a tool from a group you loaded with load_tools. Give the tool's exact name and its arguments as that tool's definition describes. Tools already in your tool list are called directly, not through call_tool.";

function definitionLines(tools: readonly ModelTool[]): string {
    return tools.map((tool) => JSON.stringify({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
    })).join("\n");
}

/** What a turn with on-demand tools adds: two tools, the shorter list, and the unwrapping of call_tool. */
export interface OnDemandTurn {
    readonly loaders: readonly RegisteredTool[];
    listed(offered: readonly ModelTool[]): readonly ModelTool[];
    /** Why the call does not run, or undefined. `call` is the tool that `written` names. */
    refusal(written: ToolCallContent, call: ToolCallContent): string | undefined;
}

/** Undefined when none of the offered tools is on demand, so the request stays as it is. */
export function onDemandTurn(
    offered: readonly ModelTool[],
    held: OnDemandTools | undefined,
    agentTools: readonly string[] | undefined,
): OnDemandTurn | undefined {
    if (held === undefined || held.size === 0) return undefined;
    const groups = heldGroups(offered, held, agentTools);
    if (groups.length === 0) return undefined;
    const loaders = [loadTool(groups), callTool()];
    const hidden = new Set(groups.flatMap((group) => group.tools.map((tool) => tool.name)));
    return {
        loaders,
        listed: (tools) => [
            ...tools.filter((tool) => !hidden.has(tool.name)),
            ...loaders.map((tool) => tool.definition),
        ],
        // Only on-demand tools are checked, and arguments call_tool cannot pass on.
        refusal(written, call) {
            const usable = written.name !== CALL_TOOL || argumentsObject(written.input.arguments) !== undefined;
            if (usable && !hidden.has(call.name)) return undefined;
            const tool = offered.find((candidate) => candidate.name === call.name);
            if (tool === undefined) return undefined;
            const reason = argumentsProblem(tool.inputSchema, usable ? call.input : undefined);
            return reason === undefined
                ? undefined
                : `${tool.name} did not run: ${reason}. Its definition is:\n${definitionLines([tool])}`;
        },
    };
}

function loadTool(groups: readonly HeldGroup[]): RegisteredTool {
    return {
        placement: "internal",
        parallel: true,
        permissionOperation: "function.call",
        definition: {
            name: LOAD_TOOLS,
            description: loadDescription(groups),
            inputSchema: {
                type: "object",
                properties: { group: { type: "string" } },
                required: ["group"],
                additionalProperties: false,
            },
        },
        async execute(input) {
            const requested = String(input.group ?? "");
            const found = groups.filter((group) => group.name === requested);
            if (found.length === 0) {
                const names = groups.map((group) => group.name).join(", ");
                return output(`There is no group called ${requested}. Groups you can load: ${names}.`, true);
            }
            const definitions = definitionLines(found.flatMap((group) => group.tools));
            return output(`Loaded ${requested}. Run these tools with call_tool:\n${definitions}`, false);
        },
    };
}

// Only a call that names no tool, or names a loader, reaches this.
function callTool(): RegisteredTool {
    return {
        placement: "internal",
        permissionOperation: "function.call",
        definition: {
            name: CALL_TOOL,
            description: CALL_DESCRIPTION,
            inputSchema: {
                type: "object",
                properties: { name: { type: "string" }, arguments: { type: "object" } },
                required: ["name", "arguments"],
                additionalProperties: false,
            },
        },
        async execute(input) {
            return output(`Unknown tool: ${String(input.name ?? "")}`, true);
        },
    };
}

function output(text: string, isError: boolean): ToolOutput {
    return { kind: "output", output: text, isError };
}

/**
 * The tool a call_tool call names, as its own call. Undefined for any other call,
 * and for one that names no tool or names a loader. Unusable arguments become
 * empty here, and `refusal` keeps such a call from running.
 */
export function unwrapCallTool(written: ToolCallContent): ToolCallContent | undefined {
    if (written.name !== CALL_TOOL) return undefined;
    const name = written.input.name;
    if (typeof name !== "string" || name === "" || name === CALL_TOOL || name === LOAD_TOOLS) return undefined;
    const input = argumentsObject(written.input.arguments) ?? {};
    return { type: "tool_call", id: written.id, name, input };
}

/** The tool a stored call stands for. Readers of history use this; requests keep the call as written. */
export function realToolCall(call: ToolCallContent): ToolCallContent {
    return unwrapCallTool(call) ?? call;
}

// Some models send the arguments object as a JSON string.
function argumentsObject(value: unknown): Record<string, unknown> | undefined {
    if (value === undefined || value === null) return {};
    let parsed = value;
    if (typeof value === "string") {
        try {
            parsed = JSON.parse(value);
        } catch {
            return undefined;
        }
    }
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : undefined;
}

/**
 * The call to store in history. History sent to the provider must not change,
 * so a call_tool call stays as written unless a hook changed its input.
 */
export function storedToolCall(
    written: ToolCallContent,
    effective: ToolCallContent,
    inputChanged: boolean,
): ToolCallContent {
    if (unwrapCallTool(written) === undefined) return effective;
    if (!inputChanged) return written;
    return {
        type: "tool_call",
        id: written.id,
        name: CALL_TOOL,
        input: { name: effective.name, arguments: effective.input },
    };
}

/** The group names loaded on a branch, read from its successful load_tools calls. */
export async function loadedGroupNames(
    messages: AsyncIterable<ModelMessage> | Iterable<ModelMessage>,
): Promise<ReadonlySet<string>> {
    const requested = new Map<string, string>();
    const loaded = new Set<string>();
    for await (const message of messages) {
        if (message.role === "assistant") {
            for (const block of message.content) {
                if (block.type === "tool_call" && block.name === LOAD_TOOLS) {
                    requested.set(block.id, String(block.input.group));
                }
            }
        }
        if (message.role === "tool_result" && message.toolName === LOAD_TOOLS && !message.isError) {
            const group = requested.get(message.toolCallId);
            if (group !== undefined) loaded.add(group);
        }
    }
    return loaded;
}

const STILL_LOADED = "These tool groups are still loaded. Run their tools with call_tool:\n";

export function isStillLoadedMessage(message: ModelMessage): boolean {
    const first = message.content[0];
    return message.role === "user" && message.internal === true
        && first?.type === "text" && first.text.startsWith(STILL_LOADED);
}

/** Given to the model once after a compaction, or undefined when no held group was loaded. */
export function stillLoadedText(groups: readonly HeldGroup[], loaded: ReadonlySet<string>): string | undefined {
    const tools = groups.filter((group) => loaded.has(group.name)).flatMap((group) => group.tools);
    if (tools.length === 0) return undefined;
    return `${STILL_LOADED}${definitionLines(tools)}`;
}

/** Why a saved tool_loading patch is refused, or undefined when it is fine. Unknown names pass. */
export function onDemandRefusal(
    patch: {
        readonly groups?: Readonly<Record<string, string | null>>;
        readonly tools?: Readonly<Record<string, string | null>>;
    },
    sessionTools: readonly RegisteredTool[],
): string | undefined {
    const group = Object.entries(patch.groups ?? {})
        .find(([key, value]) => value === "on_demand" && !canBeOnDemandGroup(key));
    if (group !== undefined) return `The ${group[0]} group cannot be loaded on demand.`;
    const tool = sessionTools.find((candidate) =>
        patch.tools !== undefined
        && Object.hasOwn(patch.tools, candidate.definition.name)
        && patch.tools[candidate.definition.name] === "on_demand"
        && !canBeOnDemandTool(candidate));
    return tool === undefined ? undefined : `The ${tool.definition.name} tool cannot be loaded on demand.`;
}

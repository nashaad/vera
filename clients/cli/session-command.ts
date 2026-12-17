import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveAgentIdentifier } from "./agent-id.ts";
import { resolveBoundModelRef } from "../../src/model/pool-names.ts";
import { loadPoolFile } from "../../src/model/pool-file-loader.ts";
import { CLI_COMMANDS } from "./help.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import type { HostLockfile } from "../../src/host/lockfile.ts";
import { AgentAttachError } from "../../src/host/attached-client.ts";
import { listAgentPageThroughHost, type ListedAgentsPage } from "../../src/host/agent-list-client.ts";
import { AnswerRefusedError, answerThroughHost, type SessionAnswer } from "../../src/host/session-answer-client.ts";
import {
    interruptThroughHost,
    sendPromptThroughHost,
    setSessionModelThroughHost,
    SessionNameError,
    startSessionThroughHost,
    type ModelChange,
    type QueueAction,
    type SendOutcome,
    type StartSessionOptions,
} from "../../src/host/session-control-client.ts";
import { readSessionStatusThroughHost, type SessionStatus } from "../../src/host/session-status-client.ts";
import { compactThroughHost, type CompactResult } from "../../src/host/session-compact-client.ts";
import { waitForAttentionThroughHost, type AttentionResult } from "../../src/host/session-wait-client.ts";
import {
    listRewindPointsThroughHost,
    rewindThroughHost,
    type RewindPoint,
    type RewindResult,
} from "../../src/host/session-rewind-client.ts";

type Verb = "start" | "send" | "answer" | "interrupt" | "model" | "status" | "wait" | "list" | "compact" | "rewind";

const VERBS: readonly Verb[] = ["start", "send", "answer", "interrupt", "model", "status", "wait", "list", "compact", "rewind"];

const VALUE_FLAGS: Record<Verb, readonly string[]> = {
    start: ["--workspace", "--model", "--effort", "--name", "--permission-mode", "--agent"],
    send: ["--file"],
    answer: ["--text", "--notes", "--request"],
    interrupt: ["--queue"],
    model: ["--model", "--effort"],
    status: [],
    wait: ["--timeout"],
    list: ["--workspace"],
    compact: [],
    rewind: [],
};

const SWITCH_FLAGS: Partial<Record<Verb, readonly string[]>> = {
    rewind: ["--list"],
};

const QUEUE_ACTIONS: readonly QueueAction[] = ["keep", "send", "clear"];
const LIST_LIMIT = 500;
const REWIND_PREVIEW_LENGTH = 200;
const WAIT_DEFAULT_MS = 3_600_000;
const WAIT_MAX_MS = 86_400_000;
const WAIT_UNIT_MS: Readonly<Record<string, number>> = { "": 1_000, s: 1_000, m: 60_000, h: 3_600_000 };

export type RewindRequest = "list" | number | "last";

export interface SessionCommandOperations {
    start(options: StartSessionOptions): Promise<string>;
    send(agentId: string, text: string): Promise<SendOutcome>;
    answer(agentId: string, answer: SessionAnswer, requestPrefix?: string): Promise<void>;
    interrupt(agentId: string, queue: QueueAction): Promise<void>;
    changeModel(agentId: string, change: ModelChange): Promise<void>;
    status(agentId: string): Promise<SessionStatus>;
    wait(agentId: string, timeoutMs: number): Promise<AttentionResult>;
    compact(agentId: string): Promise<CompactResult>;
    listRewindPoints(agentId: string): Promise<readonly RewindPoint[]>;
    rewind(agentId: string, target: number | "last"): Promise<RewindResult>;
    listAgents(): Promise<readonly RegisteredAgentSummary[]>;
    listPage(cursor?: string): Promise<ListedAgentsPage>;
    libraryModel(workspace: string, ref: string): Promise<string | undefined>;
}

export interface SessionCommandInput {
    readFile(path: string): Promise<string>;
    readStdin(): Promise<string>;
}

export type SessionCommandDependencies = SessionCommandOperations & SessionCommandInput;

export interface SessionHostSockets {
    live(): Promise<string>;
    start(): Promise<string>;
}

export interface SessionHostLookup {
    readonly lockfile: Pick<HostLockfile, "read">;
    startHost(): Promise<string>;
}

// Any host in the protocol range answers session commands, whatever its build; the lockfile read refuses one outside the range.
export function sessionHostSockets(lookup: SessionHostLookup): SessionHostSockets {
    const live = async (): Promise<string | undefined> => (await lookup.lockfile.read())?.socket_path;
    return {
        live: async () => {
            const socket = await live();
            if (socket === undefined) throw new Error("No live Vera host");
            return socket;
        },
        start: async () => await live() ?? lookup.startHost(),
    };
}

export interface SessionOutput {
    write(text: string): unknown;
}

type PromptSource =
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "file"; readonly path: string }
    | { readonly kind: "stdin" };

type SessionCommand =
    | { readonly verb: "start"; readonly options: StartSessionOptions }
    | { readonly verb: "send"; readonly agentId: string; readonly source: PromptSource }
    | { readonly verb: "answer"; readonly agentId: string; readonly answer: SessionAnswer; readonly requestId?: string }
    | { readonly verb: "interrupt"; readonly agentId: string; readonly queue: QueueAction }
    | { readonly verb: "model"; readonly agentId: string; readonly change: ModelChange }
    | { readonly verb: "status"; readonly agentId: string }
    | { readonly verb: "wait"; readonly agentId: string; readonly timeoutMs: number }
    | { readonly verb: "list"; readonly workspace?: string }
    | { readonly verb: "compact"; readonly agentId: string }
    | { readonly verb: "rewind"; readonly agentId: string; readonly request: RewindRequest };

class SessionCommandError extends Error {
    constructor(message: string, readonly exitCode: 1 | 4) {
        super(message);
    }
}

export function sessionCommandDependencies(
    host: SessionHostSockets,
    overrides: Partial<SessionCommandDependencies> = {},
): SessionCommandDependencies {
    return { ...residentSessionOperations(host), ...defaultSessionInput(), ...overrides };
}

export async function runSessionCommand(
    args: readonly string[],
    dependencies: SessionCommandDependencies,
    output: SessionOutput,
    errorOutput: SessionOutput,
): Promise<number> {
    const command = parseSessionCommand(args);
    if (command === undefined) {
        for (const row of sessionUsageRows(args[0])) errorOutput.write(`usage: ${row}\n`);
        return 2;
    }
    try {
        return (await execute(command, dependencies, output)) ?? 0;
    } catch (error) {
        errorOutput.write(`${failureMessage(error, command)}\n`);
        return failureCode(error);
    }
}

export function formatSessionStatus(status: SessionStatus): string {
    const parts: string[] = [status.state];
    if (status.contextTokens !== undefined) {
        parts.push(`context=${status.contextTokens}${status.contextCapacity === undefined ? "" : `/${status.contextCapacity}`}`);
    }
    if (status.spendUsd !== undefined) parts.push(`spend=${status.spendUsd.toFixed(4)}`);
    parts.push(`subagents=${status.subagentsRunning}`, `commands=${status.backgroundCommands}`, `queued=${status.queuedPrompts}`);
    if (status.heldPrompts > 0) parts.push(`held=${status.heldPrompts}`);
    if (status.failure !== undefined) parts.push(`error=${oneLine(status.failure)}`);
    if (status.pending !== undefined) {
        parts.push(`${status.pending.kind} request=${status.pending.requestId.slice(0, 8)} ${oneLine(status.pending.summary)}`);
    }
    return `${parts.join(" ")}\n`;
}

export function residentSessionOperations(host: SessionHostSockets): SessionCommandOperations {
    return {
        start: async (options) => startSessionThroughHost(await host.start(), options),
        send: async (agentId, text) => sendPromptThroughHost(await host.live(), agentId, text),
        answer: async (agentId, answer, requestPrefix) => answerThroughHost(await host.live(), agentId, answer, requestPrefix),
        interrupt: async (agentId, queue) => interruptThroughHost(await host.live(), agentId, queue),
        changeModel: async (agentId, change) => setSessionModelThroughHost(await host.live(), agentId, change),
        status: async (agentId) => readSessionStatusThroughHost(await host.live(), agentId),
        wait: async (agentId, timeoutMs) => waitForAttentionThroughHost(() => host.live(), agentId, { timeoutMs }),
        compact: async (agentId) => compactThroughHost(await host.live(), agentId),
        listRewindPoints: async (agentId) => listRewindPointsThroughHost(await host.live(), agentId),
        rewind: async (agentId, target) => rewindThroughHost(await host.live(), agentId, target),
        listAgents: async () => (await listAgentPageThroughHost(await host.live(), { live: true })).agents,
        listPage: async (cursor) => listAgentPageThroughHost(
            await host.live(),
            { live: true, ...(cursor === undefined ? {} : { cursor }) },
        ),
        libraryModel: async (workspace, ref) => {
            const bound = resolveBoundModelRef(loadPoolFile({ repoRoot: workspace }).merged, ref);
            return bound === undefined ? undefined : `${bound.provider}/${bound.model}`;
        },
    };
}

function defaultSessionInput(): SessionCommandInput {
    return {
        readFile: (path) => readFile(path, "utf8"),
        readStdin: () => Bun.stdin.text(),
    };
}

function isVerb(value: string | undefined): value is Verb {
    return VERBS.some((verb) => verb === value);
}

function sessionUsageRows(verb: string | undefined): string[] {
    const prefix = isVerb(verb) ? `vera session ${verb} ` : "vera session ";
    return CLI_COMMANDS.map((command) => command.usage).filter((usage) => usage.startsWith(prefix));
}

interface ReadFlags {
    readonly positionals: readonly string[];
    readonly values: ReadonlyMap<string, string>;
    readonly switches: ReadonlySet<string>;
}

function readFlags(
    args: readonly string[],
    valueFlags: readonly string[],
    switchFlags: readonly string[] = [],
): ReadFlags | undefined {
    const positionals: string[] = [];
    const values = new Map<string, string>();
    const switches = new Set<string>();
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!;
        if (!arg.startsWith("--")) {
            positionals.push(arg);
            continue;
        }
        if (switchFlags.includes(arg)) {
            if (switches.has(arg)) return undefined;
            switches.add(arg);
            continue;
        }
        const value = args[index + 1];
        if (!valueFlags.includes(arg) || value === undefined || values.has(arg)) return undefined;
        values.set(arg, value);
        index += 1;
    }
    return { positionals, values, switches };
}

// Accepts a positive integer with an optional s, m or h unit; no unit means seconds.
function parseWaitTimeout(value: string | undefined): number | undefined {
    if (value === undefined) return WAIT_DEFAULT_MS;
    const match = /^([0-9]+)([smh]?)$/.exec(value);
    if (match === null) return undefined;
    const count = Number(match[1]);
    const milliseconds = count * WAIT_UNIT_MS[match[2]!]!;
    if (!Number.isSafeInteger(milliseconds) || count === 0 || milliseconds > WAIT_MAX_MS) return undefined;
    return milliseconds;
}

function parseRewindTarget(value: string | undefined): number | "last" | undefined {
    if (value === "last") return "last";
    if (value === undefined || !/^[0-9]+$/.test(value)) return undefined;
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function parseSessionCommand(args: readonly string[]): SessionCommand | undefined {
    const verb = args[0];
    if (!isVerb(verb)) return undefined;
    const flags = readFlags(args.slice(1), VALUE_FLAGS[verb], SWITCH_FLAGS[verb]);
    if (flags === undefined) return undefined;
    const { positionals, values, switches } = flags;
    // An empty target would match every session by prefix.
    if (positionals[0] === "") return undefined;
    switch (verb) {
        case "start": {
            if (positionals.length !== 0) return undefined;
            return {
                verb,
                options: {
                    workspace: resolve(values.get("--workspace") ?? process.cwd()),
                    ...optional("model", values.get("--model")),
                    ...optional("effort", values.get("--effort")),
                    ...optional("name", values.get("--name")),
                    ...optional("approvalMode", values.get("--permission-mode")),
                    ...optional("agent", values.get("--agent")),
                },
            };
        }
        case "send": {
            const [agentId, text, extra] = positionals;
            if (agentId === undefined || extra !== undefined) return undefined;
            const file = values.get("--file");
            if (file !== undefined) {
                return text === undefined ? { verb, agentId, source: { kind: "file", path: file } } : undefined;
            }
            if (text === undefined) return undefined;
            return { verb, agentId, source: text === "-" ? { kind: "stdin" } : { kind: "text", text } };
        }
        case "answer": {
            const [agentId, word, extra] = positionals;
            if (agentId === undefined || extra !== undefined) return undefined;
            const notes = values.get("--notes");
            const requestId = values.get("--request");
            const text = values.get("--text");
            if (requestId === "") return undefined;
            const requestPart = requestId === undefined ? {} : { requestId };
            if (text !== undefined) {
                if (word !== undefined || notes !== undefined) return undefined;
                return { verb, agentId, answer: { kind: "text", text }, ...requestPart };
            }
            if (word === undefined) return undefined;
            if (word === "approve") {
                return notes === undefined ? { verb, agentId, answer: { kind: "approve" }, ...requestPart } : undefined;
            }
            if (word === "deny") {
                return { verb, agentId, answer: { kind: "deny", ...optional("notes", notes) }, ...requestPart };
            }
            return { verb, agentId, answer: { kind: "choice", choice: word, ...optional("notes", notes) }, ...requestPart };
        }
        case "interrupt": {
            const [agentId, extra] = positionals;
            const queue = values.get("--queue") ?? "keep";
            if (agentId === undefined || extra !== undefined || !isQueueAction(queue)) return undefined;
            return { verb, agentId, queue };
        }
        case "model": {
            const [agentId, extra] = positionals;
            const model = values.get("--model");
            const effort = values.get("--effort");
            if (agentId === undefined || extra !== undefined) return undefined;
            if (model === undefined && effort === undefined) return undefined;
            return { verb, agentId, change: { ...optional("model", model), ...optional("effort", effort) } };
        }
        case "status": {
            const [agentId, extra] = positionals;
            if (agentId === undefined || extra !== undefined) return undefined;
            return { verb, agentId };
        }
        case "wait": {
            const [agentId, extra] = positionals;
            const timeoutMs = parseWaitTimeout(values.get("--timeout"));
            if (agentId === undefined || extra !== undefined || timeoutMs === undefined) return undefined;
            return { verb, agentId, timeoutMs };
        }
        case "list": {
            if (positionals.length !== 0) return undefined;
            const workspace = values.get("--workspace");
            return { verb, ...(workspace === undefined ? {} : { workspace: resolve(workspace) }) };
        }
        case "compact": {
            const [agentId, extra] = positionals;
            if (agentId === undefined || extra !== undefined) return undefined;
            return { verb, agentId };
        }
        case "rewind": {
            const [agentId, target, extra] = positionals;
            if (agentId === undefined || extra !== undefined) return undefined;
            if (switches.has("--list")) {
                return target === undefined ? { verb, agentId, request: "list" } : undefined;
            }
            const parsed = parseRewindTarget(target);
            return parsed === undefined ? undefined : { verb, agentId, request: parsed };
        }
    }
}

function isQueueAction(value: string): value is QueueAction {
    return QUEUE_ACTIONS.some((action) => action === value);
}

function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
    return value === undefined ? {} : { [key]: value } as Record<K, string>;
}

// Returns the exit code for verbs that report one; every other verb exits 0.
async function execute(command: SessionCommand, dependencies: SessionCommandDependencies, output: SessionOutput): Promise<number | void> {
    switch (command.verb) {
        case "start":
            try {
                output.write(`${await dependencies.start(command.options)}\n`);
            } catch (error) {
                // The session exists even when its name was refused, so its id still goes out.
                if (error instanceof SessionNameError) output.write(`${error.agentId}\n`);
                throw error;
            }
            return;
        case "list":
            await listSessions(command.workspace, dependencies, output);
            return;
        case "send": {
            const text = await promptText(command.source, dependencies);
            const agentId = await resolveTarget(command.agentId, dependencies);
            output.write(`${await dependencies.send(agentId, text)}\n`);
            return;
        }
        case "answer": {
            const agentId = await resolveTarget(command.agentId, dependencies);
            await dependencies.answer(agentId, command.answer, command.requestId);
            return;
        }
        case "interrupt":
            await dependencies.interrupt(await resolveTarget(command.agentId, dependencies), command.queue);
            return;
        case "model": {
            const agent = await resolveAgent(command.agentId, dependencies);
            const change = await libraryChange(command.change, agent, dependencies);
            await dependencies.changeModel(agent?.id ?? command.agentId, change);
            return;
        }
        case "status": {
            const agentId = await resolveTarget(command.agentId, dependencies);
            output.write(formatSessionStatus(await dependencies.status(agentId)));
            return;
        }
        case "wait": {
            const agentId = await resolveTarget(command.agentId, dependencies);
            return finishWait(await dependencies.wait(agentId, command.timeoutMs), command.agentId, output);
        }
        case "compact":
            await compactSession(await resolveTarget(command.agentId, dependencies), dependencies, output);
            return;
        case "rewind":
            await rewindSession(command.agentId, command.request, dependencies, output);
            return;
    }
}

function finishWait(result: AttentionResult, typedId: string, output: SessionOutput): number {
    switch (result.outcome) {
        case "idle":
        case "failed":
        case "waiting":
        case "timeout":
            if (result.status !== undefined) output.write(formatSessionStatus(result.status));
            return { idle: 0, failed: 6, waiting: 3, timeout: 5 }[result.outcome];
        case "gone":
            throw new SessionCommandError(`No live session has the id ${typedId}. Run 'vera session list' to see them.`, 4);
    }
}

async function compactSession(agentId: string, dependencies: SessionCommandDependencies, output: SessionOutput): Promise<void> {
    const result = await dependencies.compact(agentId);
    if (result.outcome === "not_needed") {
        output.write("not_needed\n");
        return;
    }
    if (result.outcome === "compacted") {
        const counts = [
            ...(result.before === undefined ? [] : [`before=${result.before}`]),
            ...(result.after === undefined ? [] : [`after=${result.after}`]),
        ];
        output.write(`${["compacted", ...counts].join(" ")}\n`);
        return;
    }
    const reason = oneLine(result.reason ?? "");
    throw new SessionCommandError(reason === "" ? result.outcome : `${result.outcome}: ${reason}`, 1);
}

async function rewindSession(
    agentId: string,
    request: RewindRequest,
    dependencies: SessionCommandDependencies,
    output: SessionOutput,
): Promise<void> {
    const target = await resolveTarget(agentId, dependencies);
    if (request === "list") {
        for (const point of await dependencies.listRewindPoints(target)) {
            const fields = [String(point.number), oneLine(point.timestamp), previewPrompt(point.prompt)];
            output.write(`${fields.join("\t")}\n`);
        }
        return;
    }
    const result = await dependencies.rewind(target, request);
    output.write(result.prompt.endsWith("\n") ? result.prompt : `${result.prompt}\n`);
}

function previewPrompt(prompt: string): string {
    return [...oneLine(prompt)].slice(0, REWIND_PREVIEW_LENGTH).join("");
}

async function promptText(source: PromptSource, dependencies: SessionCommandDependencies): Promise<string> {
    if (source.kind === "text") return source.text;
    if (source.kind === "file") return dependencies.readFile(source.path);
    return dependencies.readStdin();
}

// The host checks only the provider, so an unknown model would fail on the next turn instead.
async function libraryChange(
    change: ModelChange,
    agent: RegisteredAgentSummary | undefined,
    dependencies: SessionCommandDependencies,
): Promise<ModelChange> {
    if (change.model === undefined || agent === undefined) return change;
    const model = await dependencies.libraryModel(agent.workspace, change.model);
    if (model === undefined) {
        throw new SessionCommandError(`${change.model} is not in the library. Run 'vera library list' to see the models.`, 1);
    }
    return { ...change, model };
}

async function resolveTarget(input: string, dependencies: SessionCommandDependencies): Promise<string> {
    return (await resolveAgent(input, dependencies))?.id ?? input;
}

// Undefined when nothing matches; the host then reports the id as not found.
async function resolveAgent(
    input: string,
    dependencies: SessionCommandDependencies,
): Promise<RegisteredAgentSummary | undefined> {
    const agents = await dependencies.listAgents();
    if (!agents.some((agent) => agent.id === input || agent.name === input)) {
        const titled = agents.filter((agent) => agent.title === input);
        if (titled.length === 1) return titled[0];
        if (titled.length > 1) {
            throw new SessionCommandError(
                `${input} names more than one session. Use one of ${titled.map((agent) => agent.id).join(", ")}.`,
                1,
            );
        }
    }
    const target = resolveAgentIdentifier(input, agents);
    if (target.status === "ambiguous") {
        throw new SessionCommandError(
            `${input} matches more than one session. Name one of ${target.candidates.join(", ")}.`,
            1,
        );
    }
    return agents.find((agent) => agent.id === target.id);
}

async function listSessions(workspace: string | undefined, dependencies: SessionCommandDependencies, output: SessionOutput): Promise<void> {
    const matching: RegisteredAgentSummary[] = [];
    let cursor: string | undefined;
    do {
        const page = await dependencies.listPage(cursor);
        matching.push(...page.agents.filter((agent) => workspace === undefined || resolve(agent.workspace) === workspace));
        cursor = page.nextCursor;
    } while (cursor !== undefined && matching.length <= LIST_LIMIT);
    for (const agent of matching.slice(0, LIST_LIMIT)) {
        const fields = [agent.id, agent.status, agent.workspace, agent.title ?? ""];
        output.write(`${fields.map(oneLine).join("\t")}\n`);
    }
    if (matching.length > LIST_LIMIT) output.write("more sessions not shown\n");
}

function failureCode(error: unknown): 1 | 4 {
    if (error instanceof SessionCommandError) return error.exitCode;
    if (error instanceof AgentAttachError && error.reason === "not_found") return 4;
    return 1;
}

function failureMessage(error: unknown, command: SessionCommand): string {
    if (error instanceof AgentAttachError && error.reason === "not_found" && "agentId" in command) {
        return `No live session has the id ${command.agentId}. Run 'vera session list' to see them.`;
    }
    if (error instanceof AnswerRefusedError || error instanceof SessionCommandError) return error.message;
    return error instanceof Error ? error.message : String(error);
}

function oneLine(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

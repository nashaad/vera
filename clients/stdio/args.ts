import { statSync } from "node:fs";
import { resolve } from "node:path";

import { isApprovalMode } from "../../src/sdk/permissions.ts";
import { isStartupProfile, type StartupProfile } from "../../src/startup-profile.ts";
import { isMaxSpendUsd, isMaxToolCalls, isTurnDeadlineMs, MAX_TURN_DEADLINE_MS, type SessionLimits } from "../../src/store/session-limits.ts";
import { MAX_UNATTENDED_ANSWER_TIMEOUT_MS } from "../../src/store/session-unattended.ts";

export interface StdioCreateTarget {
    readonly type: "create";
    readonly workspace?: string;
    readonly approvalMode?: string;
    readonly lifetime?: "ephemeral" | "durable";
    readonly startupProfile?: StartupProfile;
    readonly writeRoots?: readonly string[];
    readonly readRoots?: readonly string[];
    readonly agent?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly unattended?: { readonly answerTimeoutMs?: number };
    readonly limits?: SessionLimits;
}

export interface StdioAttachTarget {
    readonly type: "attach";
    readonly agentId: string;
}

export interface StdioResumeTarget {
    readonly type: "resume";
    readonly selector: string;
}

export type StdioStartTarget =
    | StdioCreateTarget
    | StdioAttachTarget
    | StdioResumeTarget;

export interface StdioParsed {
    readonly target: StdioStartTarget;
    readonly home?: string;
}

export type StdioParseResult =
    | { readonly ok: true; readonly parsed: StdioParsed }
    | { readonly ok: false; readonly error: string };

const SINGLE_VALUE_FLAGS = [
    "--workspace",
    "--permission-mode",
    "--lifetime",
    "--startup-profile",
    "--agent",
    "--model",
    "--effort",
    "--home",
    "--attach",
    "--resume",
    "--answer-timeout",
    "--turn-deadline",
    "--max-tool-calls",
    "--max-spend",
] as const;

const ROOT_FLAGS = ["--write-root", "--read-root"] as const;

const CREATE_ONLY_FLAGS = [
    "--workspace",
    "--permission-mode",
    "--lifetime",
    "--startup-profile",
    "--agent",
    "--model",
    "--effort",
    "--write-root",
    "--read-root",
    "--unattended",
    "--answer-timeout",
    "--turn-deadline",
    "--max-tool-calls",
    "--max-spend",
] as const;

type SingleValueFlag = (typeof SINGLE_VALUE_FLAGS)[number];
type RootFlag = (typeof ROOT_FLAGS)[number];

interface Collected {
    readonly singles: Map<SingleValueFlag, string>;
    readonly roots: Record<RootFlag, string[]>;
    unattended: boolean;
}

// Parses `vera stdio ...`. Every error names the flag at fault.
export function parseStdioCommand(
    args: readonly string[],
    cwd: string,
): StdioParseResult {
    const collected: Collected = {
        singles: new Map(),
        roots: { "--write-root": [], "--read-root": [] },
        unattended: false,
    };
    const error = collectFlags(args.slice(1), collected);
    if (error !== undefined) return { ok: false, error };

    const { singles, roots, unattended } = collected;
    const attach = singles.get("--attach");
    const resume = singles.get("--resume");
    if (attach !== undefined && resume !== undefined) {
        return fail("--attach and --resume cannot be used together.");
    }
    const homeValue = singles.get("--home");
    if (homeValue !== undefined && homeValue.length === 0) {
        return fail("--home needs a directory.");
    }
    const home = homeValue === undefined ? undefined : resolve(cwd, homeValue);
    const homePart = home === undefined ? {} : { home };

    if (attach !== undefined || resume !== undefined) {
        const offending = [
            ...singles.keys(),
            ...collectedRootFlags(roots),
            ...(unattended ? ["--unattended"] : []),
        ].find((flag) => (CREATE_ONLY_FLAGS as readonly string[]).includes(flag));
        if (offending !== undefined) {
            return fail(`${offending} only applies to a new session and cannot be used with ${attach === undefined ? "--resume" : "--attach"}.`);
        }
        const target: StdioStartTarget = attach !== undefined
            ? { type: "attach", agentId: attach }
            : { type: "resume", selector: resume! };
        return { ok: true, parsed: { target, ...homePart } };
    }

    const create = createTarget(singles, roots, unattended, cwd);
    if (!create.ok) return create;
    return { ok: true, parsed: { target: create.target, ...homePart } };
}

function collectFlags(rest: readonly string[], out: Collected): string | undefined {
    for (let index = 0; index < rest.length; index += 1) {
        const flag = rest[index]!;
        if (flag === "--unattended") {
            if (out.unattended) return "--unattended can be given only once.";
            out.unattended = true;
            continue;
        }
        const isSingle = (SINGLE_VALUE_FLAGS as readonly string[]).includes(flag);
        const isRoot = (ROOT_FLAGS as readonly string[]).includes(flag);
        if (!isSingle && !isRoot) {
            return flag.startsWith("--")
                ? `Unknown option ${flag}.`
                : `Unexpected argument ${flag}.`;
        }
        const value = rest[index + 1];
        if (value === undefined || value.length === 0 || value.startsWith("--")) {
            return `${flag} needs a value.`;
        }
        index += 1;
        if (isRoot) {
            out.roots[flag as RootFlag].push(value);
            continue;
        }
        if (out.singles.has(flag as SingleValueFlag)) {
            return `${flag} can be given only once.`;
        }
        out.singles.set(flag as SingleValueFlag, value);
    }
    return undefined;
}

function createTarget(
    singles: Map<SingleValueFlag, string>,
    roots: Record<RootFlag, string[]>,
    unattended: boolean,
    cwd: string,
): { readonly ok: true; readonly target: StdioCreateTarget } | { readonly ok: false; readonly error: string } {
    const permission = singles.get("--permission-mode");
    if (permission !== undefined && !isApprovalMode(permission)) {
        return fail(`--permission-mode ${permission} is not a permission mode.`);
    }
    const lifetime = singles.get("--lifetime");
    if (lifetime !== undefined && lifetime !== "ephemeral" && lifetime !== "durable") {
        return fail(`--lifetime must be ephemeral or durable, not ${lifetime}.`);
    }
    const startup = singles.get("--startup-profile");
    if (startup !== undefined && !isStartupProfile(startup)) {
        return fail(`--startup-profile must be default, bare, or prompt_only, not ${startup}.`);
    }
    const workspaceValue = singles.get("--workspace");
    const workspace = workspaceValue === undefined ? undefined : resolve(cwd, workspaceValue);
    if (workspace !== undefined && !isDirectory(workspace)) {
        return fail(`--workspace ${workspaceValue} is not a directory.`);
    }
    const writeRoots = roots["--write-root"].map((root) => resolve(cwd, root));
    const readRoots = roots["--read-root"].map((root) => resolve(cwd, root));
    const agent = singles.get("--agent");
    const model = singles.get("--model");
    const effort = singles.get("--effort");
    const answerTimeout = singles.get("--answer-timeout");
    if (answerTimeout !== undefined && !unattended) {
        return fail("--answer-timeout needs --unattended.");
    }
    const answerTimeoutMs = answerTimeout === undefined ? undefined : parseAnswerTimeout(answerTimeout);
    if (answerTimeoutMs === null) {
        return fail(`--answer-timeout must be a whole number of seconds from 1 to ${MAX_ANSWER_TIMEOUT_SECONDS}, not ${answerTimeout}.`);
    }
    const limits = parseLimits(singles);
    if (!limits.ok) return limits;
    return {
        ok: true,
        target: {
            type: "create",
            ...(workspace === undefined ? {} : { workspace }),
            ...(permission === undefined ? {} : { approvalMode: permission }),
            ...(lifetime === undefined ? {} : { lifetime: lifetime as "ephemeral" | "durable" }),
            ...(startup === undefined ? {} : { startupProfile: startup as StartupProfile }),
            ...(writeRoots.length === 0 ? {} : { writeRoots }),
            ...(readRoots.length === 0 ? {} : { readRoots }),
            ...(agent === undefined ? {} : { agent }),
            ...(model === undefined ? {} : { model }),
            ...(effort === undefined ? {} : { effort }),
            ...(unattended
                ? { unattended: answerTimeoutMs === undefined ? {} : { answerTimeoutMs } }
                : {}),
            ...(limits.limits === undefined ? {} : { limits: limits.limits }),
        },
    };
}

function parseLimits(
    singles: Map<SingleValueFlag, string>,
): { readonly ok: true; readonly limits?: SessionLimits } | { readonly ok: false; readonly error: string } {
    const turnDeadline = singles.get("--turn-deadline");
    const maxToolCalls = singles.get("--max-tool-calls");
    const maxSpend = singles.get("--max-spend");
    if (turnDeadline === undefined && maxToolCalls === undefined && maxSpend === undefined) {
        return { ok: true };
    }
    const limits: { turnDeadlineMs?: number; maxToolCalls?: number; maxSpendUsd?: number } = {};
    if (turnDeadline !== undefined) {
        const ms = parseTurnDeadline(turnDeadline);
        if (ms === null) {
            return fail(`--turn-deadline must be a whole number of seconds from 1 to ${MAX_TURN_DEADLINE_MS / 1000}, not ${turnDeadline}.`);
        }
        limits.turnDeadlineMs = ms;
    }
    if (maxToolCalls !== undefined) {
        const count = parseMaxToolCalls(maxToolCalls);
        if (count === null) {
            return fail(`--max-tool-calls must be a whole number above zero, not ${maxToolCalls}.`);
        }
        limits.maxToolCalls = count;
    }
    if (maxSpend !== undefined) {
        const usd = parseMaxSpend(maxSpend);
        if (usd === null) {
            return fail(`--max-spend must be a decimal amount above zero in US dollars, such as 2 or 0.50, not ${maxSpend}.`);
        }
        limits.maxSpendUsd = usd;
    }
    return { ok: true, limits };
}

// Returns null for a value that is not a whole number of seconds in range.
function parseTurnDeadline(value: string): number | null {
    if (!/^\d+$/.test(value)) return null;
    const ms = Number(value) * 1000;
    return isTurnDeadlineMs(ms) ? ms : null;
}

function parseMaxToolCalls(value: string): number | null {
    if (!/^\d+$/.test(value)) return null;
    const count = Number(value);
    return isMaxToolCalls(count) ? count : null;
}

function parseMaxSpend(value: string): number | null {
    if (!/^\d+(\.\d+)?$/.test(value)) return null;
    const usd = Number(value);
    return isMaxSpendUsd(usd) ? usd : null;
}

const MAX_ANSWER_TIMEOUT_SECONDS = MAX_UNATTENDED_ANSWER_TIMEOUT_MS / 1000;

// Returns null for a value that is not a whole number of seconds in range.
function parseAnswerTimeout(value: string): number | null {
    if (!/^\d+$/.test(value)) return null;
    const seconds = Number(value);
    if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_ANSWER_TIMEOUT_SECONDS) return null;
    return seconds * 1000;
}

function collectedRootFlags(roots: Record<RootFlag, string[]>): string[] {
    return ROOT_FLAGS.filter((flag) => roots[flag].length > 0);
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

function fail(error: string): { readonly ok: false; readonly error: string } {
    return { ok: false, error };
}

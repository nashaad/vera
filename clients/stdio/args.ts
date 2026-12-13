import { statSync } from "node:fs";
import { resolve } from "node:path";

import { isApprovalMode } from "../../src/sdk/permissions.ts";
import { isStartupProfile, type StartupProfile } from "../../src/startup-profile.ts";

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
] as const;

type SingleValueFlag = (typeof SINGLE_VALUE_FLAGS)[number];
type RootFlag = (typeof ROOT_FLAGS)[number];

interface Collected {
    readonly singles: Map<SingleValueFlag, string>;
    readonly roots: Record<RootFlag, string[]>;
}

// Parses `vera stdio ...`. Every error names the flag at fault.
export function parseStdioCommand(
    args: readonly string[],
    cwd: string,
): StdioParseResult {
    const collected: Collected = {
        singles: new Map(),
        roots: { "--write-root": [], "--read-root": [] },
    };
    const error = collectFlags(args.slice(1), collected);
    if (error !== undefined) return { ok: false, error };

    const { singles, roots } = collected;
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
        const offending = [...singles.keys(), ...collectedRootFlags(roots)]
            .find((flag) => (CREATE_ONLY_FLAGS as readonly string[]).includes(flag));
        if (offending !== undefined) {
            return fail(`${offending} only applies to a new session and cannot be used with ${attach === undefined ? "--resume" : "--attach"}.`);
        }
        const target: StdioStartTarget = attach !== undefined
            ? { type: "attach", agentId: attach }
            : { type: "resume", selector: resume! };
        return { ok: true, parsed: { target, ...homePart } };
    }

    const create = createTarget(singles, roots, cwd);
    if (!create.ok) return create;
    return { ok: true, parsed: { target: create.target, ...homePart } };
}

function collectFlags(rest: readonly string[], out: Collected): string | undefined {
    for (let index = 0; index < rest.length; index += 1) {
        const flag = rest[index]!;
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
        },
    };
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

import { CORE_PERMISSION_OPERATIONS, isReservedOperation } from "./permission-operations.ts";
export { CORE_PERMISSION_OPERATIONS } from "./permission-operations.ts";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, parse, resolve, sep } from "node:path";

import type { HookToolCall } from "../sdk/hooks.ts";
import { isSandboxInspection, type SandboxInspection } from "../sdk/sandbox.ts";
import {
    isApprovalMode,
    isBuiltInPermissionMode,
    parseApprovalMode,
    type ApprovalMode,
    type BuiltInPermissionModeName,
} from "../sdk/permissions.ts";
import {
    nestedShellCommands,
    scannedExecutableIndex,
    shellCdIndex,
    simpleCommandExecutableIndex,
} from "../tools/bash-danger.ts";
import {
    scanReadings,
    scanSimpleCommands,
    type ScanReading,
} from "../tools/bash-scan.ts";
import {
    commandsOf,
    isBashParserReady,
    parseBashScript,
    type BashCommand,
    type BashLoop,
    type BashRedirect,
    type BashRedirectOperator,
    type BashStatement,
} from "../tools/bash-parser.ts";
import {
    toolCommandInput,
    toolPermissionInputs,
    toolPermissionOperation,
} from "../tools/execute.ts";
import type { PermissionInputSpec } from "../tools/types.ts";
import type { RegisteredTool } from "../tools/types.ts";
import {
    canonicalPermissionPath,
    type PlacementRoots,
    placeInWorkspace,
} from "./workspace-scope.ts";
import {
    applyPermissionGrant,
    isPermissionGrant,
    isPermissionPredicate,
    isToolScopedGrantOperation,
    permissionGrantProposals,
    permissionPredicateMatches,
    type PermissionGrant,
    type PermissionGrantProposal,
} from "./permission-grants.ts";
import { urlHost } from "./permission-host.ts";
import { permissionRuleMatches } from "./permission-rules.ts";
import {
    applyPermissionPreference,
    isPermissionPreference,
    type PermissionPreference,
} from "./permission-preferences.ts";

export { isApprovalMode, parseApprovalMode };
export type { ApprovalMode };
export {
    isPermissionGrant,
    isPermissionGrantProposal,
    isPermissionPredicate,
    permissionGrantProposals,
} from "./permission-grants.ts";
export type {
    PermissionGrant,
    PermissionGrantKind,
    PermissionGrantProposal,
} from "./permission-grants.ts";
export {
    addPermissionPreference,
    defaultPermissionPreferencesPath,
    isPermissionPreference,
    listPermissionPreferences,
    loadPermissionPreferences,
    removePermissionPreference,
} from "./permission-preferences.ts";
export type { PermissionPreference } from "./permission-preferences.ts";

export type PermissionOutcome = "allow" | "review" | "ask" | "deny";
export type PermissionVerb = "read" | "write" | "delete" | "unknown";
export type PermissionScope = "workspace" | "outside_workspace";

export interface PermissionAction {
    readonly tool: string;
    readonly verb: PermissionVerb;
    readonly path?: string;
    readonly host?: string;
    readonly scope?: PermissionScope;
    readonly otherWorktree?: true;
    // Set only for a write by a file tool under a declared session write root.
    readonly writeRoot?: true;
    readonly operation?: string;
    readonly executable?: string;
}

export interface PermissionRequest {
    readonly toolCall: HookToolCall;
    readonly workspace: string;
    readonly homeDirectory: string;
    // Keyed by bashTargetPaths output. When set, a target missing from it is unknown.
    readonly realShellTargets?: ReadonlyMap<string, string>;
    // Canonical roots; only file-tool writes use them.
    readonly writeRoots?: readonly string[];
    // Canonical roots; only reads of a path use them.
    readonly readRoots?: readonly string[];
}

export interface PermissionPredicate {
    readonly tool?: string;
    readonly verb?: PermissionVerb;
    readonly path?: string;
    readonly pathGlob?: string;
    readonly host?: string;
    readonly scope?: PermissionScope;
    readonly otherWorktree?: boolean;
    readonly writeRoot?: boolean;
    readonly operation?: string;
    readonly executable?: string;
}

export interface PermissionRule {
    readonly name: string;
    readonly when: PermissionPredicate;
    readonly then: PermissionOutcome;
}

export interface PermissionMode {
    readonly name: string;
    readonly rules: readonly PermissionRule[];
    readonly defaultOutcome: PermissionOutcome;
    readonly reviewerProfile?: string;
}

export interface PermissionInspection {
    readonly selected: PermissionMode;
    readonly availableModes: readonly string[];
    readonly activeGrants: readonly PermissionGrant[];
    readonly activePreferences?: readonly PermissionPreference[];
    readonly userRules?: readonly PermissionRule[];
    // The sandbox state of the process that ran the session, when it reported one.
    readonly sandbox?: SandboxInspection;
}

export interface PermissionActionDecision {
    readonly action: PermissionAction;
    readonly outcome: PermissionOutcome;
    readonly rule: string;
    readonly grant?: string;
    readonly preference?: string;
    // An ask from permission_rules: preferences and session grants do not lift it.
    readonly liftable?: false;
}

export interface AllowToolPermission {
    readonly behavior: "allow";
    readonly reason?: string;
    readonly actions: readonly PermissionActionDecision[];
}

export interface ReviewToolPermission {
    readonly behavior: "review";
    readonly reason: string;
    readonly actions: readonly PermissionActionDecision[];
    readonly reviewerProfile: string;
}

export interface AskToolPermission {
    readonly behavior: "ask";
    readonly reason: string;
    readonly actions: readonly PermissionActionDecision[];
}

export interface DenyToolPermission {
    readonly behavior: "deny";
    readonly reason: string;
    readonly actions: readonly PermissionActionDecision[];
    readonly source: "mode" | "accident_guard";
}

export type ToolPermissionDecision =
    | AllowToolPermission
    | ReviewToolPermission
    | AskToolPermission
    | DenyToolPermission;

export interface DecideToolPermissionOptions {
    readonly homeDirectory?: string;
    readonly permissionModes?: Readonly<Record<string, PermissionMode>>;
    readonly permissionRules?: readonly PermissionRule[];
    readonly permissionPreferences?: readonly PermissionPreference[];
    readonly extensionTools?: readonly RegisteredTool[];
    readonly scratchDir?: string;
    readonly realShellTargets?: ReadonlyMap<string, string>;
    // Canonical roots from the session header; only file-tool writes match them.
    readonly writeRoots?: readonly string[];
    // Canonical roots from the session header; only reads of a path match them.
    readonly readRoots?: readonly string[];
}

const SECRET_FILE_HYGIENE_DENY_GLOBS: readonly string[] = [
    ".env",
    "*.pem",
    "id_rsa",
];

const ROUTINE_RULES: readonly PermissionRule[] = [
    ...SECRET_FILE_HYGIENE_DENY_GLOBS.map((glob): PermissionRule => ({
        name: `routine.secret_file_hygiene_deny.${glob}`,
        when: { verb: "read", pathGlob: glob },
        then: "deny",
    })),
    {
        name: "routine.user_interaction",
        when: { tool: "ask_user" },
        then: "allow",
    },
    {
        name: "routine.agent_spawn",
        when: { operation: "agent.spawn" },
        then: "allow",
    },
    {
        name: "routine.agent_message",
        when: { operation: "agent.message" },
        then: "allow",
    },
    {
        name: "routine.agent_close",
        when: { operation: "agent.close" },
        then: "allow",
    },
    {
        name: "routine.agent_inbox",
        when: { operation: "agent.inbox" },
        then: "allow",
    },
    {
        name: "routine.agent_roster",
        when: { operation: "agent.roster" },
        then: "allow",
    },
    {
        name: "routine.process_read",
        when: { operation: "process.read" },
        then: "allow",
    },
    {
        name: "routine.memory_write",
        when: { operation: "memory.write" },
        then: "allow",
    },
    {
        name: "routine.data_read",
        when: { operation: "data.read" },
        then: "allow",
    },
    {
        name: "routine.extension_storage_read",
        when: { operation: "extension.storage.read" },
        then: "allow",
    },
    {
        name: "routine.extension_storage_write",
        when: { operation: "extension.storage.write" },
        then: "allow",
    },
    {
        name: "routine.function_call",
        when: { operation: "function.call" },
        then: "allow",
    },
    {
        name: "routine.web_search",
        when: { operation: "web.search" },
        then: "allow",
    },
    {
        name: "routine.web_fetch",
        when: { operation: "web.fetch" },
        then: "allow",
    },
    {
        name: "routine.read",
        when: { verb: "read" },
        then: "allow",
    },
    {
        name: "routine.workspace_write",
        when: { verb: "write", scope: "workspace" },
        then: "allow",
    },
    {
        name: "routine.write_root_write",
        when: { verb: "write", writeRoot: true },
        then: "allow",
    },
    {
        name: "routine.git_commit",
        when: { operation: "git.commit" },
        then: "allow",
    },
];

// A write or delete in another worktree of the session's repository is
// checked ahead of a person's allow rule: ask asks, auto sends it to review.
const OTHER_WORKTREE_RULES: readonly PermissionRule[] = [
    {
        name: "routine.other_worktree_write",
        when: { verb: "write", otherWorktree: true },
        then: "ask",
    },
    {
        name: "routine.other_worktree_delete",
        when: { verb: "delete", otherWorktree: true },
        then: "ask",
    },
];

const READONLY_RULES: readonly PermissionRule[] = [
    ...SECRET_FILE_HYGIENE_DENY_GLOBS.map((glob): PermissionRule => ({
        name: `readonly.secret_file_hygiene_deny.${glob}`,
        when: { verb: "read", pathGlob: glob },
        then: "deny",
    })),
    {
        name: "readonly.user_interaction",
        when: { tool: "ask_user" },
        then: "allow",
    },
    {
        name: "readonly.process_read",
        when: { operation: "process.read" },
        then: "allow",
    },
    {
        name: "readonly.data_read",
        when: { operation: "data.read" },
        then: "allow",
    },
    {
        name: "readonly.extension_storage_read",
        when: { operation: "extension.storage.read" },
        then: "allow",
    },
    {
        name: "readonly.function_call",
        when: { operation: "function.call" },
        then: "allow",
    },
    {
        name: "readonly.read",
        when: { verb: "read" },
        then: "allow",
    },
];

export const BUILT_IN_PERMISSION_MODES: Readonly<
    Record<BuiltInPermissionModeName, PermissionMode>
> = {
    full_access: {
        name: "full_access",
        rules: [],
        defaultOutcome: "allow",
    },
    ask: {
        name: "ask",
        rules: ROUTINE_RULES,
        defaultOutcome: "ask",
    },
    auto: {
        name: "auto",
        rules: [
            ...ROUTINE_RULES,
            { name: "routine.data_write", when: { operation: "data.write" }, then: "allow" },
        ],
        defaultOutcome: "review",
        reviewerProfile: "default",
    },
    readonly: {
        name: "readonly",
        rules: READONLY_RULES,
        defaultOutcome: "deny",
    },
};

const OUTCOME_WEIGHT: Readonly<Record<PermissionOutcome, number>> = {
    allow: 0,
    review: 1,
    ask: 2,
    deny: 3,
};

type ReadOnlyClassifier = (args: readonly string[]) => boolean;

function alwaysReadOnly(): boolean {
    return true;
}

function excludingDangerousFlags(flags: readonly string[]): ReadOnlyClassifier {
    return (args) => !args.some((word) => flags.some((flag) => matchesFlag(word, flag)));
}

function matchesFlag(word: string, flag: string): boolean {
    if (word === flag) {
        return true;
    }
    if (word.startsWith("--")) {
        const separator = word.indexOf("=");
        return separator > 0 && word.slice(0, separator) === flag;
    }
    if (flag.startsWith("--") || !word.startsWith("-") || word.length <= 1) {
        return false;
    }
    return word.slice(1).includes(flag.slice(1));
}

function matchingSubcommand(subcommands: readonly string[]): ReadOnlyClassifier {
    return (args) => subcommands.includes(args[0] ?? "");
}

function boundedSleep(args: readonly string[]): boolean {
    if (args.length !== 1) return false;
    const match = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(args[0] ?? "");
    if (match === null) return false;
    const value = Number(match[1]);
    const multiplier = {
        "": 1,
        s: 1,
        m: 60,
        h: 60 * 60,
        d: 24 * 60 * 60,
    }[match[2] ?? ""];
    return Number.isFinite(value)
        && multiplier !== undefined
        && value * multiplier <= 5 * 60;
}

function readingDate(args: readonly string[]): boolean {
    return args.length === 0
        || args.every((arg) => arg.startsWith("+"));
}

// hostname NAME and -F FILE set the host name; only the query flags read.
function queryingHostname(args: readonly string[]): boolean {
    return args.every((arg) => arg.startsWith("-"))
        && excludingDangerousFlags(["-F", "--file", "-b", "--boot"])(args);
}

// -o and --output write a file and --compress-program runs one. Long options
// may be abbreviated, so only the spelled-out safe ones pass.
const SORT_LONG_FLAGS = new RegExp(
    "^--(?:reverse|unique|ignore-case|numeric-sort|general-numeric-sort"
    + "|human-numeric-sort|version-sort|month-sort|stable|ignore-leading-blanks"
    + "|dictionary-order|ignore-nonprinting|key|field-separator)(?:=.*)?$",
);

function sortingToStdout(args: readonly string[]): boolean {
    return args.every((word) =>
        word.startsWith("--")
            ? SORT_LONG_FLAGS.test(word)
            : !(word.startsWith("-") && word.slice(1).includes("o"))
    );
}

const READ_ONLY_COMMANDS: Readonly<Record<string, ReadOnlyClassifier>> = {
    cat: alwaysReadOnly,
    head: alwaysReadOnly,
    tail: alwaysReadOnly,
    wc: alwaysReadOnly,
    pwd: alwaysReadOnly,
    stat: alwaysReadOnly,
    ls: alwaysReadOnly,
    grep: alwaysReadOnly,
    cd: alwaysReadOnly,
    true: alwaysReadOnly,
    exit: alwaysReadOnly,
    test: alwaysReadOnly,
    ps: alwaysReadOnly,
    pgrep: alwaysReadOnly,
    which: alwaysReadOnly,
    du: alwaysReadOnly,
    nl: alwaysReadOnly,
    seq: alwaysReadOnly,
    cut: alwaysReadOnly,
    tr: alwaysReadOnly,
    hostname: queryingHostname,
    sort: sortingToStdout,
    rg: excludingDangerousFlags(["--pre", "--hostname-bin"]),
    sleep: boundedSleep,
    date: readingDate,
    find: excludingDangerousFlags([
        "-exec",
        "-execdir",
        "-delete",
        "-ok",
        "-okdir",
        "-fprint",
        "-fprintf",
    ]),
    fd: excludingDangerousFlags(["-x", "--exec", "-X", "--exec-batch"]),
    sed: excludingDangerousFlags(["-i", "--in-place"]),
    npm: matchingSubcommand(["list", "ls", "view", "outdated", "why"]),
    pnpm: matchingSubcommand(["list", "ls", "why", "outdated"]),
    pip: matchingSubcommand(["list", "show", "freeze"]),
    cargo: matchingSubcommand(["tree", "search"]),
};

const REDIRECT_ONLY_COMMANDS = new Set(["echo", "printf"]);

const NETWORK_GIT_OPERATIONS = new Map([
    ["clone", "git.clone"],
    ["fetch", "git.fetch"],
    ["ls-remote", "git.ls_remote"],
    ["pull", "git.pull"],
    ["push", "git.push"],
]);

// Config passed on the command line can name a program for git to run.
const GIT_UNSAFE_GLOBAL_OPTIONS = ["-c", "--config-env", "--exec-path"];

function listingRefs(
    writeFlags: readonly string[],
    listFlags: readonly string[],
): ReadOnlyClassifier {
    return (args) => {
        if (args.some((word) => writeFlags.some((flag) => matchesFlag(word, flag)))) {
            return false;
        }
        return args.every((word) => word.startsWith("-"))
            || args.some((word) => listFlags.some((flag) => matchesFlag(word, flag)));
    };
}

function readingRemotes(args: readonly string[]): boolean {
    return args[0] === "get-url"
        || args.every((word) => word === "-v" || word === "--verbose");
}

function readingConfig(args: readonly string[]): boolean {
    if (args[0] === "get" || args[0] === "list") {
        return true;
    }
    const readFlags = ["--get", "--get-all", "--get-regexp", "--list", "-l"];
    const writeFlags = [
        "--add",
        "--unset",
        "--unset-all",
        "--replace-all",
        "--rename-section",
        "--remove-section",
        "-e",
        "--edit",
    ];
    return args.some((word) => readFlags.some((flag) => matchesFlag(word, flag)))
        && !args.some((word) => writeFlags.some((flag) => matchesFlag(word, flag)));
}

const GIT_READ_SUBCOMMANDS: Readonly<Record<string, ReadOnlyClassifier>> = {
    log: excludingDangerousFlags(["--output"]),
    show: excludingDangerousFlags(["--output"]),
    diff: excludingDangerousFlags(["--output"]),
    status: alwaysReadOnly,
    blame: alwaysReadOnly,
    shortlog: alwaysReadOnly,
    describe: alwaysReadOnly,
    "rev-parse": alwaysReadOnly,
    "rev-list": alwaysReadOnly,
    "ls-files": alwaysReadOnly,
    "ls-tree": alwaysReadOnly,
    "cat-file": alwaysReadOnly,
    "merge-base": alwaysReadOnly,
    "show-ref": alwaysReadOnly,
    "for-each-ref": alwaysReadOnly,
    "name-rev": alwaysReadOnly,
    grep: excludingDangerousFlags(["-O", "--open-files-in-pager"]),
    branch: listingRefs(
        [
            "-d",
            "-D",
            "--delete",
            "-m",
            "-M",
            "--move",
            "-c",
            "-C",
            "--copy",
            "-f",
            "--force",
            "-t",
            "--track",
            "--no-track",
            "-u",
            "--set-upstream-to",
            "--unset-upstream",
            "--edit-description",
            "--create-reflog",
        ],
        [
            "-l",
            "--list",
            "--merged",
            "--no-merged",
            "--contains",
            "--no-contains",
            "--points-at",
            "--show-current",
        ],
    ),
    tag: listingRefs(
        [
            "-a",
            "--annotate",
            "-s",
            "--sign",
            "-u",
            "--local-user",
            "-f",
            "--force",
            "-d",
            "--delete",
            "-v",
            "--verify",
            "-m",
            "--message",
            "-F",
            "--file",
            "-e",
            "--edit",
        ],
        [
            "-l",
            "--list",
            "--merged",
            "--no-merged",
            "--contains",
            "--no-contains",
            "--points-at",
        ],
    ),
    worktree: matchingSubcommand(["list"]),
    stash: matchingSubcommand(["list", "show"]),
    remote: readingRemotes,
    config: readingConfig,
};


const GIT_OPTIONS_WITH_VALUE = new Set([
    "-C",
    "-c",
    "--config-env",
    "--git-dir",
    "--namespace",
    "--super-prefix",
    "--work-tree",
]);

const MAX_NESTED_SHELL_DEPTH = 4;
// Caps the characters the guard scans, so nested scripts read under several
// readings and directories cannot multiply the work. It grows with the command.
const GUARD_WORK_BASE = 1 << 20;
const GUARD_WORK_PER_CHARACTER = 16;

interface GuardWork {
    remaining: number;
}

export function reviewedGrantProposals(
    decision: ToolPermissionDecision,
): readonly PermissionGrantProposal[] {
    // Core operations such as git.push stay reviewed on every call.
    return permissionGrantProposals(decision).filter((proposal) =>
        proposal.when.operation !== undefined
        && !CORE_PERMISSION_OPERATIONS.has(proposal.when.operation)
    );
}

export function canonicalPermissionToolCall(
    toolCall: HookToolCall,
    extensionTools: readonly RegisteredTool[] = [],
): HookToolCall {
    const field = toolCommandInput(toolCall.name, extensionTools);
    if (field === undefined) return toolCall;
    const command = toolCall.input[field];
    return {
        id: toolCall.id,
        name: "bash",
        input: typeof command === "string" ? { command } : {},
    };
}

export function decideToolPermission(
    mode: ApprovalMode,
    requestedToolCall: HookToolCall,
    workspace: string,
    grants: readonly PermissionGrant[] = [],
    options: DecideToolPermissionOptions = {},
): ToolPermissionDecision {
    const toolCall = canonicalPermissionToolCall(requestedToolCall, options.extensionTools);
    const homeDirectory = options.homeDirectory ?? homedir();
    const guardReason = accidentGuardReason(toolCall, workspace, homeDirectory);
    if (guardReason !== undefined) {
        return {
            behavior: "deny",
            reason: guardReason,
            actions: [],
            source: "accident_guard",
        };
    }

    const permissionMode = builtInPermissionMode(mode)
        ?? options.permissionModes?.[mode];
    if (permissionMode === undefined) {
        return {
            behavior: "deny",
            reason: `Permission mode ${mode} is unavailable.`,
            actions: [],
            source: "mode",
        };
    }
    const command = bashCommand(toolCall);
    const writeRoots = options.writeRoots === undefined
        || options.writeRoots.length === 0
        ? undefined
        : options.writeRoots.map(canonicalPermissionPath);
    const readRoots = options.readRoots === undefined
        || options.readRoots.length === 0
        ? undefined
        : options.readRoots.map(canonicalPermissionPath);
    const decisions = extractPermissionActions({
        toolCall,
        workspace,
        homeDirectory,
        ...(options.realShellTargets === undefined
            ? {}
            : { realShellTargets: options.realShellTargets }),
        ...(writeRoots === undefined ? {} : { writeRoots }),
        ...(readRoots === undefined ? {} : { readRoots }),
    }, options.extensionTools).map((action) =>
        rescopeScratchAction(action, options.scratchDir)
    ).map((action) =>
        evaluateAction(
            permissionMode,
            action,
            grants,
            options.permissionPreferences ?? [],
            options.permissionRules ?? [],
            { home: homeDirectory, ...(command === undefined ? {} : { command }) },
        )
    );
    const effective = decisions.reduce<PermissionOutcome>(
        (outcome, decision) =>
            OUTCOME_WEIGHT[decision.outcome] > OUTCOME_WEIGHT[outcome]
                ? decision.outcome
                : outcome,
        "allow",
    );

    if (effective === "allow") {
        return { behavior: "allow", actions: decisions };
    }

    const reason = permissionReason(permissionMode, decisions, effective);
    if (effective === "review") {
        if (permissionMode.reviewerProfile === undefined) {
            return {
                behavior: "deny",
                reason: `Permission mode ${permissionMode.name} routes to review but has no reviewer profile.`,
                actions: decisions,
                source: "mode",
            };
        }
        return {
            behavior: "review",
            reason,
            actions: decisions,
            reviewerProfile: permissionMode.reviewerProfile,
        };
    }
    if (effective === "ask") {
        return { behavior: "ask", reason, actions: decisions };
    }
    return {
        behavior: "deny",
        reason,
        actions: decisions,
        source: "mode",
    };
}

// The deny pass on its own, for the moment before a waited call runs: config may
// have changed while the review or the person was deciding.
export function permissionRulesDenial(
    request: PermissionRequest,
    rules: readonly PermissionRule[],
    options: DecideToolPermissionOptions = {},
): DenyToolPermission | undefined {
    if (rules.length === 0) {
        return undefined;
    }
    const home = options.homeDirectory ?? request.homeDirectory;
    const toolCall = canonicalPermissionToolCall(request.toolCall, options.extensionTools);
    const command = bashCommand(toolCall);
    const denied = extractPermissionActions({ ...request, toolCall }, options.extensionTools)
        .map((action) => rescopeScratchAction(action, options.scratchDir))
        .flatMap((action) => {
            const rule = matchingUserRule(
                rules,
                "deny",
                action,
                command,
                home,
            );
            return rule === undefined
                ? []
                : [{ action, outcome: "deny" as const, rule: rule.name }];
        });
    if (denied.length === 0) {
        return undefined;
    }
    return {
        behavior: "deny",
        reason: `Your permission rules require deny: ${denied.map((decision) => `${describeAction(decision.action)} (${decision.rule})`).join(", ")}.`,
        actions: denied,
        source: "mode",
    };
}

export function stricterToolPermission(
    child: ToolPermissionDecision,
    parent: ToolPermissionDecision,
): ToolPermissionDecision {
    return BEHAVIOR_WEIGHT[parent.behavior] > BEHAVIOR_WEIGHT[child.behavior]
        ? parent
        : child;
}

const BEHAVIOR_WEIGHT: Readonly<
    Record<ToolPermissionDecision["behavior"], number>
> = {
    allow: 0,
    review: 1,
    ask: 2,
    deny: 3,
};

export const BUILT_IN_PERMISSION_MODE_NAMES: readonly string[] = [
    "readonly",
    "ask",
    "auto",
    "full_access",
];

// Custom modes have no order, so one is never provably narrower than another.
export function permissionModeNoWiderThan(
    candidate: string,
    ceiling: string,
): boolean {
    if (candidate === ceiling) return true;
    const candidateRank = BUILT_IN_PERMISSION_MODE_NAMES.indexOf(candidate);
    const ceilingRank = BUILT_IN_PERMISSION_MODE_NAMES.indexOf(ceiling);
    return candidateRank >= 0 && ceilingRank >= 0
        && candidateRank <= ceilingRank;
}

export function builtInPermissionMode(
    name: string,
): PermissionMode | undefined {
    return isBuiltInPermissionMode(name)
        ? BUILT_IN_PERMISSION_MODES[name]
        : undefined;
}

export function inspectPermissions(
    name: ApprovalMode,
    customModes: Readonly<Record<string, PermissionMode>> = {},
    grants: readonly PermissionGrant[] = [],
    preferences: readonly PermissionPreference[] = [],
    userRules: readonly PermissionRule[] = [],
    sandbox?: SandboxInspection,
): PermissionInspection | undefined {
    const selected = builtInPermissionMode(name) ?? customModes[name];
    if (selected === undefined) {
        return undefined;
    }
    return {
        selected: {
            name: selected.name,
            rules: selected.rules.map((rule) => ({
                name: rule.name,
                when: { ...rule.when },
                then: rule.then,
            })),
            defaultOutcome: selected.defaultOutcome,
            ...(selected.reviewerProfile === undefined
                ? {}
                : { reviewerProfile: selected.reviewerProfile }),
        },
        availableModes: [
            ...Object.keys(BUILT_IN_PERMISSION_MODES),
            ...Object.keys(customModes),
        ],
        activeGrants: grants.map((grant) => ({
            id: grant.id,
            kind: grant.kind,
            when: { ...grant.when },
            scope: grant.scope,
            lifetime: grant.lifetime,
        })),
        activePreferences: preferences.map((preference) => ({
            id: preference.id,
            when: { ...preference.when },
            createdAt: preference.createdAt,
        })),
        ...(userRules.length === 0
            ? {}
            : {
                userRules: userRules.map((rule) => ({
                    name: rule.name,
                    when: { ...rule.when },
                    then: rule.then,
                })),
            }),
        ...(sandbox === undefined ? {} : { sandbox }),
    };
}

export function isPermissionInspection(
    value: unknown,
): value is PermissionInspection {
    if (!isRecord(value)) {
        return false;
    }
    const selected = isRecord(value.selected) ? value.selected : undefined;
    return selected !== undefined
        && typeof selected.name === "string"
        && selected.name.length > 0
        && Array.isArray(selected.rules)
        && selected.rules.every(isPermissionRule)
        && isPermissionOutcome(selected.defaultOutcome)
        && (selected.reviewerProfile === undefined
            || (typeof selected.reviewerProfile === "string"
                && selected.reviewerProfile.length > 0))
        && Array.isArray(value.availableModes)
        && value.availableModes.every((name) =>
            typeof name === "string" && name.length > 0
        )
        && Array.isArray(value.activeGrants)
        && value.activeGrants.every(isPermissionGrant)
        && (value.activePreferences === undefined
            || (Array.isArray(value.activePreferences)
                && value.activePreferences.every(isPermissionPreference)))
        && (value.userRules === undefined
            || (Array.isArray(value.userRules)
                && value.userRules.every(isPermissionRule)))
        && (value.sandbox === undefined || isSandboxInspection(value.sandbox));
}

function isPermissionRule(value: unknown): value is PermissionRule {
    return isRecord(value)
        && typeof value.name === "string"
        && value.name.length > 0
        && (isPermissionPredicate(value.when)
            || (value.then === "deny" && isRecord(value.when) && Object.keys(value.when).length === 0))
        && isPermissionOutcome(value.then);
}

// Write roots lift file-tool writes only; bash keeps its sandbox and rules.
const WRITE_ROOT_FILE_TOOLS = new Set(["write", "edit"]);

export function extractPermissionActions(
    request: PermissionRequest,
    extensionTools: readonly RegisteredTool[] = [],
): readonly PermissionAction[] {
    const toolCall = canonicalPermissionToolCall(request.toolCall, extensionTools);
    const { workspace } = request;
    const actions: PermissionAction[] = [];
    const operation = toolPermissionOperation(toolCall.name, extensionTools);
    if (operation !== undefined) {
        actions.push({
            tool: toolCall.name,
            verb: "unknown",
            operation,
        });
    }
    if (toolCall.name === "bash") {
        const command = toolCall.input.command;
        if (typeof command !== "string") {
            return [{ tool: "bash", verb: "unknown" }];
        }
        return extractBashActions(
            command,
            workspace,
            request.homeDirectory,
            resolve(workspace),
            0,
            shellTargetPath(request.realShellTargets),
        );
    }
    if (toolCall.name === "process") {
        if (toolCall.input.action === "read") {
            return [{
                tool: "process",
                verb: "read",
                operation: "process.read",
            }];
        }
        if (toolCall.input.action === "kill") {
            return [{
                tool: "process",
                verb: "unknown",
                operation: "process.kill",
            }];
        }
        return [{ tool: "process", verb: "unknown" }];
    }

    // An omitted url adds no action; nor does any omitted input of an operation third-party tools cannot declare.
    // Without an operation, or for any other operation, an omitted input must stay unknown.
    const coreOperation = operation !== undefined
        && isReservedOperation(operation);
    const declaredInputs = (
        toolPermissionInputs(toolCall.name, extensionTools) ?? []
    ).filter((spec) =>
        !(actions.length > 0
            && (spec.kind === "url" || coreOperation)
            && isOmittedInput(toolCall.input[spec.field]))
    );
    if (declaredInputs.length === 0) {
        return actions.length === 0
            ? [{ tool: toolCall.name, verb: "unknown" }]
            : actions;
    }
    const writeRoots = WRITE_ROOT_FILE_TOOLS.has(toolCall.name)
        ? request.writeRoots
        : undefined;
    const inputActions = declaredInputs.map((spec) =>
        structuredInputAction(
            toolCall,
            spec,
            workspace,
            placementRoots(spec.verb, writeRoots, request.readRoots),
        )
    );
    const urlIndexes = declaredInputs.flatMap((spec, index) =>
        spec.kind === "url" ? [index] : []
    );
    const urlIndex = urlIndexes.length === 1 ? urlIndexes[0] : undefined;
    const operationHost = urlIndex !== undefined
        && declaredInputs[urlIndex]!.verb === "read"
        ? inputActions[urlIndex]!.host
        : undefined;
    const operationActions = operationHost === undefined
        ? actions
        : actions.map((action) => ({ ...action, host: operationHost }));
    return [...operationActions, ...inputActions];
}

export function evaluateAction(
    mode: PermissionMode,
    action: PermissionAction,
    grants: readonly PermissionGrant[] = [],
    preferences: readonly PermissionPreference[] = [],
    userRules: readonly PermissionRule[] = [],
    options: {
        readonly command?: string;
        readonly home?: string;
    } = {},
): PermissionActionDecision {
    const home = options.home ?? homedir();
    const denyRule = matchingUserRule(
        userRules,
        "deny",
        action,
        options.command,
        home,
    );
    if (denyRule !== undefined) {
        return { action, outcome: "deny", rule: denyRule.name };
    }

    // Process IDs are session-scoped by the host registry, so this can only reduce authority the same session already holds.
    if (action.operation === "process.kill") {
        return {
            action,
            outcome: "allow",
            rule: "core.process_kill",
        };
    }

    if (mode.name === "ask" || mode.name === "auto") {
        for (const rule of mode.rules) {
            if (
                rule.then === "deny"
                && permissionPredicateMatches(rule.when, action)
            ) {
                return { action, outcome: "deny", rule: rule.name };
            }
        }
        const userAsk = matchingUserRule(
            userRules,
            "ask",
            action,
            options.command,
            home,
        );
        if (userAsk !== undefined) {
            return {
                action,
                outcome: "ask",
                rule: userAsk.name,
                liftable: false,
            };
        }
        const otherWorktreeRule = OTHER_WORKTREE_RULES.find((rule) =>
            permissionPredicateMatches(rule.when, action)
        );
        if (otherWorktreeRule !== undefined) {
            return applyPermissionSafetyNets({
                action,
                outcome: mode.name === "auto" ? "review" : "ask",
                rule: otherWorktreeRule.name,
            }, preferences, grants);
        }
        const userAllow = matchingUserRule(
            userRules,
            "allow",
            action,
            options.command,
            home,
        );
        if (userAllow !== undefined) {
            return { action, outcome: "allow", rule: userAllow.name };
        }
    }

    for (const rule of mode.rules) {
        if (permissionPredicateMatches(rule.when, action)) {
            return applyPermissionSafetyNets({
                action,
                outcome: rule.then,
                rule: rule.name,
            }, preferences, grants);
        }
    }
    return applyPermissionSafetyNets({
        action,
        outcome: mode.defaultOutcome,
        rule: `${mode.name}.default`,
    }, preferences, grants);
}

function matchingUserRule(
    rules: readonly PermissionRule[],
    outcome: PermissionOutcome,
    action: PermissionAction,
    command: string | undefined,
    home: string,
): PermissionRule | undefined {
    return rules.find((rule) =>
        rule.then === outcome
        && permissionRuleMatches(rule, action, {
            home,
            ...(command === undefined ? {} : { command }),
        })
    );
}

function bashCommand(toolCall: HookToolCall): string | undefined {
    const command = toolCall.input.command;
    return toolCall.name === "bash" && typeof command === "string"
        ? command
        : undefined;
}

function applyPermissionSafetyNets(
    decision: PermissionActionDecision,
    preferences: readonly PermissionPreference[],
    grants: readonly PermissionGrant[],
): PermissionActionDecision {
    if (decision.liftable === false) {
        return decision;
    }
    const afterPreference = applyPermissionPreference(decision, preferences);
    return afterPreference.outcome === "allow"
        ? afterPreference
        : applyPermissionGrant(afterPreference, grants);
}

function isOmittedInput(value: unknown): boolean {
    return value === undefined || value === "";
}

function structuredInputAction(
    toolCall: HookToolCall,
    spec: PermissionInputSpec,
    workspace: string,
    roots: PlacementRoots,
): PermissionAction {
    const raw = toolCall.input[spec.field];
    if (typeof raw !== "string") {
        return { tool: toolCall.name, verb: "unknown" };
    }
    if (spec.kind === "url") {
        const host = urlHost(raw);
        return {
            tool: toolCall.name,
            verb: spec.verb,
            path: raw,
            scope: "outside_workspace",
            ...(host === undefined ? {} : { host }),
        };
    }
    if (raw.length === 0 && spec.verb !== "read") {
        return { tool: toolCall.name, verb: "unknown" };
    }
    const path = resolve(workspace, raw || ".");
    return {
        tool: toolCall.name,
        verb: spec.verb,
        path,
        ...pathPlacement(path, workspace, roots),
    };
}

// A read root only places a read inside the workspace and a write root only
// lifts a write, so each action sees one list. A shell read action has no path,
// so read roots never reach one.
function placementRoots(
    verb: PermissionVerb,
    writeRoots: readonly string[] | undefined,
    readRoots: readonly string[] | undefined,
): PlacementRoots {
    if (verb === "read") {
        return readRoots === undefined ? {} : { readRoots };
    }
    return writeRoots === undefined ? {} : { writeRoots };
}

// The bash write and delete targets as the shell would open them, unnormalized,
// for the caller to resolve into realShellTargets.
export function bashTargetPaths(
    requestedToolCall: HookToolCall,
    workspace: string,
    options: DecideToolPermissionOptions = {},
): readonly string[] {
    const toolCall = canonicalPermissionToolCall(requestedToolCall, options.extensionTools);
    const command = toolCall.input.command;
    if (toolCall.name !== "bash" || typeof command !== "string") {
        return [];
    }
    const requested: string[] = [];
    extractBashActions(
        command,
        workspace,
        options.homeDirectory ?? homedir(),
        resolve(workspace),
        0,
        (requestedPath) => {
            requested.push(requestedPath);
            return resolve(requestedPath);
        },
    );
    return requested;
}

type ShellTargetPath = (requestedPath: string) => string | undefined;

function shellTargetPath(
    realShellTargets: ReadonlyMap<string, string> | undefined,
): ShellTargetPath {
    if (realShellTargets === undefined) {
        return (requestedPath) => resolve(requestedPath);
    }
    return (requestedPath) => realShellTargets.get(requestedPath);
}

function extractBashActions(
    command: string,
    workspace: string,
    homeDirectory: string,
    initialDirectory: string | undefined,
    depth: number,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    if (!isBashParserReady()) {
        return [{ tool: "bash", verb: "unknown" }];
    }
    const script = parseBashScript(command);
    if (script.statements.length === 0) {
        return command.trim().length === 0 ? [] : [{
            tool: "bash",
            verb: "unknown",
        }];
    }

    const walk = new BashActionWalk(
        workspace,
        homeDirectory,
        initialDirectory,
        targetPath,
    );
    for (const statement of script.statements) {
        walk.visit(statement);
    }

    const nested = [
        ...script.substitutions,
        ...shellCommandPayloads(script.commands),
    ];
    if (depth >= MAX_NESTED_SHELL_DEPTH) {
        return nested.length === 0
            ? walk.actions
            : [...walk.actions, { tool: "bash", verb: "unknown" }];
    }
    return [
        ...walk.actions,
        ...nested.flatMap((source) =>
            extractBashActions(
                source,
                workspace,
                homeDirectory,
                walk.directoryChanged ? undefined : walk.workingDirectory,
                depth + 1,
                targetPath,
            )
        ),
    ];
}

class BashActionWalk {
    readonly actions: PermissionAction[] = [];
    workingDirectory: string | undefined;
    // Substitutions and shell -c payloads are checked after the walk, not
    // where they ran, so once a cd happened their directory is unknown.
    directoryChanged = false;

    constructor(
        private readonly workspace: string,
        private readonly homeDirectory: string,
        initialDirectory: string | undefined,
        private readonly targetPath: ShellTargetPath,
    ) {
        this.workingDirectory = initialDirectory;
    }

    visit(statement: BashStatement): void {
        if (statement.kind === "command") {
            this.visitCommand(statement);
            return;
        }
        if (statement.kind === "chain") {
            this.visit(statement.left);
            this.visit(statement.right);
            return;
        }
        if (statement.kind === "loop") {
            this.visitLoop(statement);
            return;
        }
        if (statement.kind === "pipeline") {
            const before = this.workingDirectory;
            for (const stage of statement.stages) {
                this.workingDirectory = before;
                this.visit(stage);
            }
            this.workingDirectory = before;
            return;
        }
        this.actions.push({ tool: "bash", verb: "unknown" });
        this.workingDirectory = undefined;
    }

    // A cd in the body moves every later iteration, so no relative path in
    // the loop can be resolved from where it started.
    private visitLoop(loop: BashLoop): void {
        const changesDirectory = commandsOf(loop).some((command) =>
            executableName(command.words) === "cd"
        );
        if (changesDirectory) {
            this.workingDirectory = undefined;
            this.directoryChanged = true;
        }
        for (const statement of [...loop.condition, ...loop.body]) {
            this.visit(statement);
        }
        if (changesDirectory) {
            this.workingDirectory = undefined;
        }
    }

    private visitCommand(command: BashCommand): void {
        this.actions.push(
            ...actionsForSimpleCommand(
                command,
                this.workspace,
                this.workingDirectory,
                this.homeDirectory,
                this.targetPath,
            ),
        );
        if (executableName(command.words) === "cd") {
            this.directoryChanged = true;
        }
        this.workingDirectory = nextTrackedDirectory(
            command,
            this.workingDirectory,
            this.homeDirectory,
        );
    }
}

function shellCommandPayloads(
    commands: readonly BashCommand[],
): readonly string[] {
    const payloads: string[] = [];
    for (const { words } of commands) {
        const executableIndex = simpleCommandExecutableIndex(words);
        const executable = basename(words[executableIndex] ?? "");
        if (!NESTED_SHELLS.has(executable)) {
            continue;
        }
        const flagIndex = words.findIndex((word, index) =>
            index > executableIndex && /^-[^-]*c/.test(word)
        );
        const payload = flagIndex === -1 ? undefined : words[flagIndex + 1];
        if (payload !== undefined) {
            payloads.push(payload);
        }
    }
    return payloads;
}

const NESTED_SHELLS = new Set(["bash", "sh", "zsh"]);

function executableName(words: readonly string[]): string {
    return basename(words[simpleCommandExecutableIndex(words)] ?? "");
}

function nextWorkingDirectory(
    words: readonly string[],
    executableIndex: number,
    workingDirectory: string | undefined,
    homeDirectory: string,
): string | undefined {
    if (basename(words[executableIndex] ?? "") !== "cd") {
        return workingDirectory;
    }
    const target = words[executableIndex + 1];
    return target === undefined
        ? resolve(homeDirectory)
        : resolveShellTarget(target, workingDirectory, homeDirectory);
}

// Allowing `cd` makes this load-bearing: a wrong answer lets a later relative
// write look like it is inside the workspace. The accident guard keeps the
// looser function above.
function nextTrackedDirectory(
    command: BashCommand,
    workingDirectory: string | undefined,
    homeDirectory: string,
): string | undefined {
    const { words } = command;
    const executableIndex = shellCdIndex(words);
    if (executableIndex === undefined) {
        return workingDirectory;
    }
    // Bash 3.2 reads `time` after `time`, `!` or `if` as a program and does
    // not change directory. A background `cd` changes none either.
    if (
        command.background === true
        || executableIndex !== shellCdIndex(words, undefined, false)
    ) {
        return undefined;
    }
    const targets = words.slice(executableIndex + 1);
    const [target] = targets;
    if (
        command.hasNonLiteralWords
        || targets.length > 1
        || (target !== undefined && !isFollowableCdTarget(target))
    ) {
        return undefined;
    }
    return nextWorkingDirectory(
        words,
        executableIndex,
        workingDirectory,
        homeDirectory,
    );
}

// A bare name may be found through CDPATH, and an option or `-` is not a path.
function isFollowableCdTarget(target: string): boolean {
    return isAbsolute(target)
        || target === "~"
        || target.startsWith("~/")
        || target === "."
        || target === ".."
        || target.startsWith("./")
        || target.startsWith("../");
}

function actionsForSimpleCommand(
    command: BashCommand,
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    const { words } = command;
    const executableIndex = simpleCommandExecutableIndex(words);
    const executable = basename(words[executableIndex] ?? "");
    const redirects = redirectActions(
        command.redirects,
        workspace,
        workingDirectory,
        homeDirectory,
        targetPath,
    );
    if (executable.length === 0) {
        return [{ tool: "bash", verb: "unknown" }, ...redirects];
    }
    if (executable === "git") {
        return [
            ...gitActions(words, executableIndex, command.hasNonLiteralWords),
            ...redirects,
        ];
    }
    if (executable === "rm") {
        return [
            ...rmActions(
                words,
                executableIndex,
                workspace,
                workingDirectory,
                homeDirectory,
                targetPath,
            ),
            ...redirects,
        ];
    }
    const writeCommand = FILE_WRITE_COMMANDS[executable];
    if (writeCommand !== undefined) {
        if (command.hasNonLiteralWords) {
            return [
                { tool: "bash", verb: "unknown", executable },
                ...redirects,
            ];
        }
        return [
            ...writeCommandActions(
                writeCommand,
                words,
                executableIndex,
                executable,
                workspace,
                workingDirectory,
                homeDirectory,
                targetPath,
            ),
            ...redirects,
        ];
    }
    const readOnlyClassifier = READ_ONLY_COMMANDS[executable];
    if (
        readOnlyClassifier !== undefined
        && wordsCanBeChecked(command, executableIndex, readOnlyClassifier)
        && readOnlyClassifier(words.slice(executableIndex + 1))
    ) {
        return [{ tool: "bash", verb: "read", executable }, ...redirects];
    }
    if (REDIRECT_ONLY_COMMANDS.has(executable)) {
        return redirects.length === 0
            ? [{ tool: "bash", verb: "read", executable }]
            : redirects;
    }
    return [{ tool: "bash", verb: "unknown", executable }, ...redirects];
}

// A non-literal word can hide a flag, so only a command that is read-only
// whatever its flags may take one. A non-literal word at or before the
// executable could be the command itself, so that never passes.
function wordsCanBeChecked(
    command: BashCommand,
    executableIndex: number,
    classifier: ReadOnlyClassifier,
): boolean {
    if (!command.hasNonLiteralWords) {
        return true;
    }
    return classifier === alwaysReadOnly
        && command.firstNonLiteralIndex !== undefined
        && executableIndex < command.firstNonLiteralIndex;
}

const INERT_REDIRECT_TARGETS = new Set([
    "/dev/null",
    "/dev/stdout",
    "/dev/stderr",
    "/dev/stdin",
]);

function isInertRedirectTarget(target: string): boolean {
    return INERT_REDIRECT_TARGETS.has(target);
}

const WRITING_REDIRECT_OPERATORS = new Set<BashRedirectOperator>([
    ">",
    ">>",
    "&>",
    "&>>",
]);

function isWritingRedirect(redirect: BashRedirect): boolean {
    if (WRITING_REDIRECT_OPERATORS.has(redirect.operator)) {
        return true;
    }
    if (redirect.operator !== ">&") {
        return false;
    }
    return redirect.target === undefined
        || !/^\d+-?$/.test(redirect.target);
}

function redirectActions(
    redirects: readonly BashRedirect[],
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    const actions: PermissionAction[] = [];
    for (const redirect of redirects) {
        if (!isWritingRedirect(redirect)) {
            continue;
        }
        if (redirect.target === undefined) {
            actions.push({
                tool: "bash",
                verb: "unknown",
                executable: "shell_redirect",
            });
            continue;
        }
        if (isInertRedirectTarget(redirect.target)) {
            actions.push({
                tool: "bash",
                verb: "read",
                executable: "shell_redirect",
            });
            continue;
        }
        actions.push(shellPathAction(
            "write",
            redirect.target,
            "shell_redirect",
            workspace,
            workingDirectory,
            homeDirectory,
            targetPath,
        ));
    }
    return actions;
}

function gitActions(
    words: readonly string[],
    executableIndex: number,
    hasNonLiteralWords: boolean,
): readonly PermissionAction[] {
    const subcommandIndex = gitSubcommandIndex(words, executableIndex + 1);
    const subcommand = words[subcommandIndex] ?? "";
    if (subcommand === "commit") {
        return [{
            tool: "bash",
            verb: "write",
            operation: "git.commit",
            executable: "git",
        }];
    }
    const networkOperation = NETWORK_GIT_OPERATIONS.get(subcommand);
    if (networkOperation !== undefined) {
        return [{
            tool: "bash",
            verb: "unknown",
            operation: networkOperation,
            executable: "git",
        }];
    }
    if (subcommand === "remote" && words[subcommandIndex + 1] === "update") {
        return [{
            tool: "bash",
            verb: "unknown",
            operation: "git.remote_update",
            executable: "git",
        }];
    }
    const readOnlyClassifier = Object.hasOwn(GIT_READ_SUBCOMMANDS, subcommand)
        ? GIT_READ_SUBCOMMANDS[subcommand]
        : undefined;
    const globalOptions = words.slice(executableIndex + 1, subcommandIndex);
    if (
        readOnlyClassifier !== undefined
        && !hasNonLiteralWords
        && !globalOptions.some((word) =>
            GIT_UNSAFE_GLOBAL_OPTIONS.some((flag) => matchesFlag(word, flag))
        )
        && readOnlyClassifier(words.slice(subcommandIndex + 1))
    ) {
        return [{ tool: "bash", verb: "read", executable: "git" }];
    }
    return [{ tool: "bash", verb: "unknown", executable: "git" }];
}

function rmActions(
    words: readonly string[],
    executableIndex: number,
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    const parsed = parseRm(words.slice(executableIndex + 1));
    if (parsed.targets.length === 0) {
        return [{ tool: "bash", verb: "unknown", executable: "rm" }];
    }
    return parsed.targets.map((target) =>
        shellPathAction(
            "delete",
            target,
            "rm",
            workspace,
            workingDirectory,
            homeDirectory,
            targetPath,
        )
    );
}

const FILE_WRITE_COMMANDS: Record<string, WriteCommandSpec | undefined> = {
    cp: { operands: "copy", flagsWithValues: ["-t", "--target-directory"] },
    mv: {
        operands: "copy",
        consumesSources: true,
        flagsWithValues: ["-t", "--target-directory"],
    },
    touch: {
        operands: "targets",
        flagsWithValues: ["-r", "-d", "-t", "--reference", "--date"],
    },
    mkdir: { operands: "targets", flagsWithValues: ["-m", "--mode"] },
};

type WriteCommandSpec = {
    readonly operands: "targets" | "copy";
    readonly consumesSources?: boolean;
    readonly flagsWithValues: readonly string[];
};

function writeCommandActions(
    spec: WriteCommandSpec,
    words: readonly string[],
    executableIndex: number,
    executable: string,
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    const unknown = [{ tool: "bash", verb: "unknown", executable }] as const;
    const operands = parseWriteCommandOperands(
        words.slice(executableIndex + 1),
        spec.flagsWithValues,
    );
    if (operands === undefined) {
        return unknown;
    }
    const action = (verb: "read" | "write" | "delete", target: string) =>
        verb === "read"
            ? { tool: "bash", verb, executable } as const
            : shellPathAction(
                verb,
                target,
                executable,
                workspace,
                workingDirectory,
                homeDirectory,
                targetPath,
            );
    if (spec.operands === "targets") {
        return operands.length === 0
            ? unknown
            : operands.map((target) => action("write", target));
    }
    const destination = operands.at(-1);
    if (operands.length < 2 || destination === undefined) {
        return unknown;
    }
    const sources = operands.slice(0, -1);
    return [
        ...sources.flatMap((source) =>
            spec.consumesSources === true
                ? [action("read", source), action("delete", source)]
                : [action("read", source)]
        ),
        action("write", destination),
    ];
}

function parseWriteCommandOperands(
    words: readonly string[],
    flagsWithValues: readonly string[],
): readonly string[] | undefined {
    const operands: string[] = [];
    let optionsEnded = false;
    for (const word of words) {
        if (!optionsEnded && word === "--") {
            optionsEnded = true;
            continue;
        }
        if (!optionsEnded && word.startsWith("-") && word.length > 1) {
            if (
                flagsWithValues.some((flag) =>
                    word === flag
                    || word.startsWith(`${flag}=`)
                    || (!flag.startsWith("--")
                        && !word.startsWith("--")
                        && word.includes(flag.slice(1)))
                )
            ) {
                return undefined;
            }
            continue;
        }
        operands.push(word);
    }
    return operands;
}

function shellPathAction(
    verb: "write" | "delete",
    target: string,
    executable: string,
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): PermissionAction {
    const requestedPath = requestedShellTarget(
        target,
        workingDirectory,
        homeDirectory,
    );
    const path = requestedPath === undefined
        ? undefined
        : targetPath(requestedPath);
    return path === undefined
        ? { tool: "bash", verb: "unknown", executable }
        : {
            tool: "bash",
            verb,
            path,
            ...pathPlacement(path, workspace),
            executable,
        };
}

function permissionReason(
    mode: PermissionMode,
    decisions: readonly PermissionActionDecision[],
    effective: PermissionOutcome,
): string {
    const matches = decisions
        .filter((decision) => decision.outcome === effective)
        .map((decision) =>
            `${describeAction(decision.action)} (${decision.rule})`
        );
    return `Permission mode ${mode.name} requires ${effective}: ${matches.join(", ")}.`;
}

function isPermissionOutcome(value: unknown): value is PermissionOutcome {
    return value === "allow"
        || value === "review"
        || value === "ask"
        || value === "deny";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeAction(action: PermissionAction): string {
    if (action.operation !== undefined && !isToolScopedGrantOperation(action.operation)) {
        return action.operation;
    }
    if (action.path !== undefined) {
        return `${action.verb} ${action.path}`;
    }
    return action.executable === undefined
        ? `${action.tool}:${action.verb}`
        : `${action.executable}:${action.verb}`;
}

function rescopeScratchAction(
    action: PermissionAction,
    scratchDir: string | undefined,
): PermissionAction {
    if (
        scratchDir === undefined
        || action.path === undefined
        || action.scope !== "outside_workspace"
    ) {
        return action;
    }
    const root = resolve(scratchDir);
    const path = resolve(action.path);
    if (path !== root && !path.startsWith(`${root}${sep}`)) {
        return action;
    }
    const { otherWorktree: _otherWorktree, ...inside } = action;
    return { ...inside, scope: "workspace" };
}

function pathPlacement(
    path: string,
    workspace: string,
    roots: PlacementRoots = {},
): Pick<PermissionAction, "scope" | "otherWorktree" | "writeRoot"> {
    const { scope, otherWorktree, writeRoot } = placeInWorkspace(
        path,
        workspace,
        roots,
    );
    return {
        scope,
        ...(otherWorktree ? { otherWorktree: true as const } : {}),
        ...(writeRoot ? { writeRoot: true as const } : {}),
    };
}

function accidentGuardReason(
    toolCall: HookToolCall,
    workspace: string,
    homeDirectory: string,
): string | undefined {
    if (toolCall.name !== "bash") {
        return undefined;
    }
    const command = toolCall.input.command;
    if (typeof command !== "string") {
        return undefined;
    }
    const work: GuardWork = {
        remaining: GUARD_WORK_BASE + GUARD_WORK_PER_CHARACTER * command.length,
    };
    return accidentGuardForBash(
        command,
        workspace,
        homeDirectory,
        workspace,
        0,
        work,
    );
}

function accidentGuardForBash(
    command: string,
    workspace: string,
    homeDirectory: string,
    initialDirectory: string | undefined,
    depth: number,
    work: GuardWork,
): string | undefined {
    const checked = new Set<string>();
    for (const reading of scanReadings(command)) {
        const reason = accidentGuardForReading(
            command,
            reading,
            workspace,
            homeDirectory,
            initialDirectory,
            depth,
            checked,
            work,
        );
        if (reason !== undefined) {
            return reason;
        }
    }
    return undefined;
}

function accidentGuardForReading(
    command: string,
    reading: ScanReading,
    workspace: string,
    homeDirectory: string,
    initialDirectory: string | undefined,
    depth: number,
    checked: Set<string>,
    work: GuardWork,
): string | undefined {
    work.remaining -= command.length;
    if (work.remaining < 0) {
        return "Accident guard refused a command that needs more checking than it allows, because it cannot check what the inner commands delete. Run this operation manually if it is intentional.";
    }
    const scanned = scanSimpleCommands(command, reading);
    if (scanned.some((scannedCommand) => scannedCommand.unreadableDelimiter)) {
        return "Accident guard refused a command whose here-document delimiter holds an expansion, because it cannot check where the document ends. Run this operation manually if it is intentional.";
    }
    // Bash 3.2 reads `time` after `if` or `!` as a program, so its `cd` changes
    // nothing; later versions change the directory. Both are checked.
    const timeReadings = scanned.some(({ words }) => words.includes("time"))
        ? [true, false]
        : [true];
    for (const timeAfterControlWord of timeReadings) {
        let workingDirectory = initialDirectory === undefined
            ? undefined
            : resolve(initialDirectory);
        // The directory each scanned command runs in, for the scripts it starts.
        const commandDirectories: Array<string | undefined> = [];
        for (const scannedCommand of scanned) {
            const { words } = scannedCommand;
            commandDirectories.push(workingDirectory);
            const cdIndex = shellCdIndex(
                words,
                scannedCommand,
                timeAfterControlWord,
            );
            if (cdIndex !== undefined) {
                workingDirectory = nextWorkingDirectory(
                    words,
                    cdIndex,
                    workingDirectory,
                    homeDirectory,
                );
                continue;
            }
            const executableIndex = scannedExecutableIndex(scannedCommand);
            const executable = basename(words[executableIndex] ?? "");
            if (executable !== "rm") {
                continue;
            }
            const parsedRm = parseRm(words.slice(executableIndex + 1));
            if (!parsedRm.recursive) {
                continue;
            }
            for (const target of parsedRm.targets) {
                const reason = prohibitedDeletionReason(
                    target,
                    workingDirectory,
                    workspace,
                    homeDirectory,
                );
                if (reason !== undefined) {
                    return reason;
                }
            }
        }

        const nestedCommands = nestedShellCommands(command, scanned, reading);
        if (depth >= MAX_NESTED_SHELL_DEPTH) {
            if (nestedCommands.length === 0) {
                continue;
            }
            return `Accident guard refused a command with shell nested more than ${MAX_NESTED_SHELL_DEPTH} levels deep, because it cannot check what the inner commands delete. Run this operation manually if it is intentional.`;
        }
        for (const { script, directoryKnown, commandIndex } of nestedCommands) {
            // A function body or loop runs after later `cd`s, so a script is
            // checked where it appears and where the command ends.
            const directories = !directoryKnown
                ? [undefined]
                : commandIndex === undefined
                    ? [workingDirectory]
                    : [commandDirectories[commandIndex], workingDirectory];
            for (const directory of directories) {
                const key = JSON.stringify([script, directory]);
                if (checked.has(key)) {
                    continue;
                }
                checked.add(key);
                const reason = accidentGuardForBash(
                    script,
                    workspace,
                    homeDirectory,
                    directory,
                    depth + 1,
                    work,
                );
                if (reason !== undefined) {
                    return reason;
                }
            }
        }
    }
    return undefined;
}

function prohibitedDeletionReason(
    target: string,
    workingDirectory: string | undefined,
    workspace: string,
    homeDirectory: string,
): string | undefined {
    const broadGlob = isBroadImmediateGlob(target);
    const resolvedTarget = resolveShellTarget(
        broadGlob ? dirname(target) : target,
        workingDirectory,
        homeDirectory,
    );
    if (resolvedTarget === undefined) {
        return undefined;
    }
    const root = parse(resolvedTarget).root;
    const protectedReason =
        isFilesystemOrVolumeRoot(resolvedTarget, root)
            ? "a filesystem or volume root"
            : resolvedTarget === resolve(homeDirectory)
                ? broadGlob
                    ? "the contents of the home directory"
                    : "the home directory"
                : isWorkspaceOrAncestor(resolvedTarget, workspace)
                    ? broadGlob
                        ? "the contents of the workspace or one of its ancestors"
                        : resolvedTarget === resolve(workspace)
                            ? "the workspace root"
                            : "an ancestor of the workspace"
                    : undefined;
    return protectedReason === undefined
        ? undefined
        : `Accident guard refused recursive deletion of ${protectedReason}. Run this operation manually if it is intentional.`;
}

function parseRm(words: readonly string[]): {
    readonly recursive: boolean;
    readonly targets: readonly string[];
} {
    let recursive = false;
    let optionsEnded = false;
    const targets: string[] = [];
    for (const word of words) {
        if (!optionsEnded && word === "--") {
            optionsEnded = true;
            continue;
        }
        if (!optionsEnded && word.startsWith("-")) {
            recursive = recursive
                || word === "--recursive"
                || (!word.startsWith("--")
                    && (word.includes("r") || word.includes("R")));
            continue;
        }
        targets.push(word);
    }
    return { recursive, targets };
}

function resolveShellPath(
    target: string,
    workingDirectory: string,
    homeDirectory: string,
): string {
    if (target === "~") {
        return resolve(homeDirectory);
    }
    if (target.startsWith("~/")) {
        return resolve(homeDirectory, target.slice(2));
    }
    return resolve(workingDirectory, target);
}

function resolveShellTarget(
    target: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
): string | undefined {
    if (target.length === 0 || hasShellExpansion(target)) {
        return undefined;
    }
    if (target === "~" || target.startsWith("~/")) {
        return resolveShellPath(target, homeDirectory, homeDirectory);
    }
    if (target.startsWith("~")) {
        return undefined;
    }
    if (isAbsolute(target)) {
        return resolve(target);
    }
    return workingDirectory === undefined
        ? undefined
        : resolve(workingDirectory, target);
}

// Left unnormalized: after a symlink, `..` climbs from where the link points.
function requestedShellTarget(
    target: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
): string | undefined {
    if (target.length === 0 || hasShellExpansion(target)) {
        return undefined;
    }
    if (target === "~" || target.startsWith("~/")) {
        return `${homeDirectory}${target.slice(1)}`;
    }
    if (target.startsWith("~")) {
        return undefined;
    }
    if (isAbsolute(target)) {
        return target;
    }
    return workingDirectory === undefined
        ? undefined
        : `${workingDirectory}${sep}${target}`;
}

function isWorkspaceOrAncestor(candidate: string, workspace: string): boolean {
    const root = resolve(workspace);
    return candidate === root || root.startsWith(`${candidate}${sep}`);
}

function isBroadImmediateGlob(target: string): boolean {
    const name = basename(target);
    return name === "*"
        || name === ".*"
        || name === "?"
        || name === "{*,.*}";
}

function isFilesystemOrVolumeRoot(path: string, filesystemRoot: string): boolean {
    if (path === filesystemRoot) {
        return true;
    }
    if (process.platform !== "darwin") {
        return false;
    }
    const parts = path.split(sep).filter((part) => part.length > 0);
    return parts.length === 2 && parts[0] === "Volumes";
}

function hasUnresolvedExpansion(target: string): boolean {
    return target.includes("$(")
        || target.includes("`")
        || target.includes("$")
        || target.includes("${");
}

function hasShellExpansion(target: string): boolean {
    return hasUnresolvedExpansion(target)
        || target.includes("*")
        || target.includes("?")
        || target.includes("[")
        || target.includes("{");
}

function gitSubcommandIndex(words: readonly string[], start: number): number {
    let index = start;
    while (index < words.length) {
        const word = words[index] ?? "";
        if (GIT_OPTIONS_WITH_VALUE.has(word)) {
            index += 2;
        } else if (word.startsWith("-")) {
            index += 1;
        } else {
            break;
        }
    }
    return index;
}

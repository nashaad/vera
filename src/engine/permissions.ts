import { CORE_PERMISSION_OPERATIONS, isReservedOperation } from "./permission-operations.ts";
export { CORE_PERMISSION_OPERATIONS } from "./permission-operations.ts";
import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, parse, resolve, sep } from "node:path";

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
import { isInSecretPlace, isSecretFolder, SECRET_FILE_GLOBS } from "../tools/secret-file-names.ts";
import { commandNamesNetworkShare, misleadsWindows } from "../tools/windows-paths.ts";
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
    type BashWord,
    type BashStatement,
    type ParsedBashScript,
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
import { keepsProjectEnv, loneCopy } from "./secret-copy.ts";
import {
    applyPermissionGrant,
    isPermissionGrant,
    isPermissionPredicate,
    isToolScopedGrantOperation,
    permissionGrantProposals,
    pathBasenameMatchesGlob,
    permissionPredicateMatches,
    type PermissionGrant,
    type PermissionGrantProposal,
} from "./permission-grants.ts";
import { urlHost } from "./permission-host.ts";
import { sedOnlyReads } from "./sed-script.ts";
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
    // Set only for a command that reads a file or folder that is secret by its place.
    readonly secretPlace?: true;
    // A `.env` that a command copies within the project under the same name.
    readonly secretCopy?: true;
    // Set only for a write by a file tool under a declared session write root.
    readonly writeRoot?: true;
    readonly operation?: string;
    readonly executable?: string;
    // No grant or preference covers the action, and none is offered for it.
    readonly reusable?: false;
}

export interface PermissionRequest {
    readonly toolCall: HookToolCall;
    readonly workspace: string;
    readonly homeDirectory: string;
    // Keyed by bashTargetPaths and readInputPaths output. A shell write missing from it is unknown.
    readonly realShellTargets?: ReadonlyMap<string, string>;
    // The call before file tools replaced a path with the file it leads to.
    readonly writtenToolCall?: HookToolCall;
    // Canonical roots; only file-tool writes use them.
    readonly writeRoots?: readonly string[];
    // Canonical roots; only reads of a path use them.
    readonly readRoots?: readonly string[];
    readonly platform?: NodeJS.Platform;
    // Canonical folders the user added; paths in them are placed in the workspace.
    readonly addedFolders?: readonly string[];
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
    readonly writtenToolCall?: HookToolCall;
    // Canonical roots from the session header; only file-tool writes match them.
    readonly writeRoots?: readonly string[];
    // Canonical roots from the session header; only reads of a path match them.
    readonly readRoots?: readonly string[];
    // Folders the user added to the session.
    readonly addedFolders?: readonly string[];
}

const ROUTINE_RULES: readonly PermissionRule[] = [
    ...SECRET_FILE_GLOBS.map((glob): PermissionRule => ({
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
    ...SECRET_FILE_GLOBS.map((glob): PermissionRule => ({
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
    return (args) => !args.some((word) => flags.some((flag) => mayBeFlag(word, flag)));
}

// Many programs accept any unambiguous start of a long option, so a start of
// a dangerous one counts as that option.
function mayBeFlag(word: string, flag: string): boolean {
    if (word.startsWith("--") && word !== "--") {
        return flag.startsWith(word.split("=")[0]!);
    }
    return matchesFlag(word, flag);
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

// npm reads the project's .npmrc, which can name the git program it runs for a
// git, URL or folder package, so only registry package names pass.
const NPM_QUERY_FLAG = new RegExp(
    "^(?:-g|-l|-a|-p|-s|-w|--(?:json|long|all|parseable|global|production|prod|dev"
    + "|link|workspaces|package-lock-only|silent|depth(?:=\\d+)?|workspace(?:=[\\w@/.-]+)?|omit=\\w+|include=\\w+))$",
);
const NPM_QUERY_OPERAND = /^(?:@[\w.-]+\/)?\w[\w.-]*(?:@[\w.^~<>=*+ -]*)?$/;

function queryingNpm(args: readonly string[]): boolean {
    if (!matchingSubcommand(["list", "ls", "view", "outdated", "why"])(args)) {
        return false;
    }
    // `-r` means nothing to npm when it lists.
    const lists = args[0] === "list" || args[0] === "ls";
    return args.slice(1).every((word) =>
        (lists && word === "-r") || NPM_QUERY_FLAG.test(word) || NPM_QUERY_OPERAND.test(word)
    );
}

// --python runs the interpreter it names and --log writes a file.
function queryingPip(args: readonly string[]): boolean {
    return matchingSubcommand(["list", "show", "freeze"])(args)
        && excludingDangerousFlags(["--python", "--log", "--log-file"])(args);
}

// pnpm and cargo are left out: both run programs the workspace names, from
// .pnpmfile.cjs, .cargo/config.toml or rust-toolchain.toml, for any subcommand.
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
        "-fls",
        "-fprint",
        "-fprintf",
    ]),
    fd: (args) => !args.some(isFdExecFlag),
    sed: sedOnlyReads,
    npm: queryingNpm,
    pip: queryingPip,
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
        // `--format` and `--sort` take the next word as a value.
        const flags = args.filter((_, index) =>
            !["--format", "--sort"].some((flag) =>
                index > 0 && !args[index - 1]!.includes("=") && mayBeFlag(args[index - 1]!, flag)
            )
        );
        if (flags.some((word) => writeFlags.some((flag) => mayBeFlag(word, flag)))) {
            return false;
        }
        return flags.every((word) => word.startsWith("-"))
            || flags.some((word) => listFlags.some((flag) => matchesFlag(word, flag)));
    };
}

function readingRemotes(args: readonly string[]): boolean {
    return args[0] === "get-url"
        || args.every((word) => word === "-v" || word === "--verbose");
}

function readingConfig(args: readonly string[]): boolean {
    const readFlags = ["--get", "--get-all", "--get-regexp", "--list", "-l"];
    const writeFlags = [
        "--add",
        "--unset",
        "--unset-all",
        "--replace-all",
        "--rename-section",
        "--remove-section",
        "--comment",
        "-e",
        "--edit",
    ];
    // Git stops reading options at the first name, and `NAME VALUE` writes.
    const options: string[] = [];
    for (let index = 0; index < args.length && args[index]!.startsWith("-"); index += 1) {
        options.push(args[index]!);
        if (["-f", "--file", "--blob", "--type", "--default"].includes(args[index]!)) index += 1;
    }
    return (args[0] === "get" || args[0] === "list"
        || options.some((word) => readFlags.some((flag) => matchesFlag(word, flag))))
        && !args.some((word) => writeFlags.some((flag) => mayBeFlag(word, flag)));
}

// Every subcommand that prints a log or a diff can write it to a file instead.
const writesNoOutputFile = excludingDangerousFlags(["--output"]);

const GIT_READ_SUBCOMMANDS: Readonly<Record<string, ReadOnlyClassifier>> = {
    log: alwaysReadOnly,
    show: alwaysReadOnly,
    diff: alwaysReadOnly,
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
    "--attr-source",
    "--config-env",
    "--git-dir",
    "--namespace",
    "--shallow-file",
    "--super-prefix",
    "--work-tree",
]);

const GIT_GLOBAL_FLAGS = new Set([
    "-P", "-p", "-h", "-v", "--bare", "--exec-path", "--glob-pathspecs", "--help",
    "--icase-pathspecs", "--literal-pathspecs", "--no-advice", "--no-lazy-fetch",
    "--no-optional-locks", "--no-pager", "--no-replace-objects", "--noglob-pathspecs",
    "--paginate", "--version",
]);

// An option git may read a value for, unknown here, would make that value look
// like the subcommand.
function isKnownGitGlobalOption(value: string): boolean {
    return GIT_GLOBAL_FLAGS.has(value) || GIT_OPTIONS_WITH_VALUE.has(value)
        || value.startsWith("--exec-path=")
        || (value.startsWith("--") && GIT_OPTIONS_WITH_VALUE.has(value.split("=")[0]!));
}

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
    const addedFolders = (options.addedFolders ?? []).map(canonicalPermissionPath);
    const guardReason = accidentGuardReason(toolCall, [workspace, ...addedFolders], homeDirectory);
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
        ...(options.writtenToolCall === undefined
            ? {}
            : { writtenToolCall: options.writtenToolCall }),
        ...(writeRoots === undefined ? {} : { writeRoots }),
        ...(readRoots === undefined ? {} : { readRoots }),
        addedFolders,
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
    const { workspace, platform = process.platform } = request;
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
        if (commandNamesNetworkShare(command, platform)) {
            return [{ tool: "bash", verb: "unknown" }];
        }
        return extractBashActions(
            command,
            workspace,
            request.homeDirectory,
            resolve(workspace),
            0,
            shellTargetPath(request.realShellTargets, request.addedFolders),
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
        markSecretPlace(structuredInputAction(
            toolCall,
            spec,
            workspace,
            {
                ...placementRoots(spec.verb, writeRoots, request.readRoots),
                ...(request.addedFolders === undefined
                    ? {}
                    : { addedFolders: request.addedFolders }),
            },
            platform,
        ))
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
    const otherNameReads = declaredInputs.flatMap((spec, index) =>
        secretReadsUnderOtherNames(toolCall, spec, inputActions[index]!, request)
    );
    return [...operationActions, ...inputActions, ...otherNameReads];
}

// A path input is opened under one name and may have been written as another,
// or lead to another. A secret under any of them is a secret read.
function secretReadsUnderOtherNames(
    toolCall: HookToolCall,
    spec: PermissionInputSpec,
    action: PermissionAction,
    request: PermissionRequest,
): readonly PermissionAction[] {
    const raw = toolCall.input[spec.field];
    if (spec.kind !== "path" || spec.verb !== "read" || typeof raw !== "string") {
        return [];
    }
    const { workspace } = request;
    const written = request.writtenToolCall?.input[spec.field];
    const names = [
        typeof written === "string" ? resolve(workspace, written || ".") : undefined,
        request.realShellTargets?.get(resolve(workspace, raw || ".")),
    ];
    const placement = {
        ...placementRoots("read", undefined, request.readRoots),
        addedFolders: request.addedFolders ?? [],
    };
    return [...new Set(names)].flatMap((path) => {
        if (path === undefined || path === action.path) {
            return [];
        }
        if (!namesSecretFile(path) && !isInSecretPlace(path)) {
            return [];
        }
        return [markSecretPlace({
            tool: toolCall.name,
            verb: "read",
            path,
            ...pathPlacement(path, workspace, placement),
        })];
    });
}

const MODES_THAT_REFUSE_SECRETS = new Set(["readonly", "ask", "auto"]);

function markSecretPlace(action: PermissionAction): PermissionAction {
    return action.verb === "read" && action.path !== undefined && isInSecretPlace(action.path)
        ? { ...action, secretPlace: true }
        : action;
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

    // Beside the mode's rules, which name files and are sent to every client.
    if (action.secretPlace === true && MODES_THAT_REFUSE_SECRETS.has(mode.name)) {
        return { action, outcome: "deny", rule: `${mode.name}.secret_place_deny` };
    }

    // A shell-state marker only withholds grants and routine allows; it
    // describes no effect, so a read-only command stays readable.
    if (mode.name === "readonly" && isShellStateMarker(action)) {
        return { action, outcome: "allow", rule: "readonly.shell_state_marker" };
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
        // Ahead of the mode's deny rules, and no user allow rule or grant lifts it.
        if (action.secretCopy === true) {
            return { action, outcome: "ask", rule: `${mode.name}.secret_copy_ask`, liftable: false };
        }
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
        if (writesGitDirectory(action)) {
            // Only an entry that names a path may lift this.
            return applyPermissionSafetyNets({
                action,
                outcome: mode.name === "auto" ? "review" : "ask",
                rule: "routine.git_directory_write",
            }, preferences.filter(namesPath), grants.filter(namesPath));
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

function writesGitDirectory(action: PermissionAction): boolean {
    return (action.verb === "write" || action.verb === "delete")
        && action.path !== undefined
        && action.path.split(sep).some((part) =>
            (process.platform === "linux" ? part : part.toLowerCase()) === ".git"
        );
}

function namesPath({ when }: { readonly when: PermissionPredicate }): boolean {
    return when.path !== undefined || when.pathGlob !== undefined;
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
    platform: NodeJS.Platform,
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
    if (
        (raw.length === 0 && spec.verb !== "read")
        || misleadsWindows(raw, workspace, platform)
    ) {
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

// The paths a tool declares it reads, for the caller to resolve into realShellTargets.
export function readInputPaths(
    requestedToolCall: HookToolCall,
    workspace: string,
    extensionTools: readonly RegisteredTool[] = [],
): readonly string[] {
    const toolCall = canonicalPermissionToolCall(requestedToolCall, extensionTools);
    return (toolPermissionInputs(toolCall.name, extensionTools) ?? []).flatMap((spec) => {
        const raw = toolCall.input[spec.field];
        return spec.kind === "path" && spec.verb === "read" && typeof raw === "string"
            ? [resolve(workspace, raw || ".")]
            : [];
    });
}

// The bash targets as the shell would open them, unnormalized, for the caller
// to resolve into realShellTargets.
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
        {
            resolve: (requestedPath) => {
                requested.push(requestedPath);
                return resolve(requestedPath);
            },
            addedFolders: [],
        },
    );
    return requested;
}

// How shell targets are resolved, and the added folders they are placed against.
interface ShellTargetPath {
    readonly resolve: (requestedPath: string) => string | undefined;
    readonly addedFolders: readonly string[];
}

function shellTargetPath(
    realShellTargets: ReadonlyMap<string, string> | undefined,
    addedFolders: readonly string[] = [],
): ShellTargetPath {
    return {
        resolve: realShellTargets === undefined
            ? (requestedPath) => resolve(requestedPath)
            : (requestedPath) => realShellTargets.get(requestedPath),
        addedFolders,
    };
}

function extractBashActions(
    command: string,
    workspace: string,
    homeDirectory: string,
    initialDirectory: string | undefined,
    depth: number,
    targetPath: ShellTargetPath,
    suppliedOutside = false,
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
    const suppliesText = suppliedOutside || script.suppliesText;
    if (
        script.evaluatesVariables || script.malformed
        || (suppliesText && script.commands.some(suppliesOperand))
    ) {
        // Whatever the variable holds is run or looked up as written, and what
        // the grammar could not read may run too.
        walk.actions.push(
            notReusable({ tool: "bash", verb: "unknown", executable: "shell_expansion" }),
        );
    }

    const nested = [
        ...script.substitutions,
        ...shellCommandPayloads(script.commands),
    ];
    // Such a script can change what a later name runs, so no command in it
    // is a known one.
    const known = (actions: readonly PermissionAction[]) =>
        changesShellState(script)
            ? [
                ...actions.map(notReusable),
                notReusable({ tool: "bash", verb: "unknown", executable: SHELL_STATE_MARKER }),
                ...(changesLookupState(script)
                    ? [notReusable({ tool: "bash", verb: "unknown", executable: LOOKUP_STATE_MARKER })]
                    : []),
            ]
            : actions;
    if (depth >= MAX_NESTED_SHELL_DEPTH) {
        return known(nested.length === 0
            ? walk.actions
            : [...walk.actions, { tool: "bash", verb: "unknown" }]);
    }
    const actions = [
        ...walk.actions,
        ...nested.flatMap((source) =>
            extractBashActions(
                source,
                workspace,
                homeDirectory,
                walk.directoryChanged ? undefined : walk.workingDirectory,
                depth + 1,
                targetPath,
                suppliesText,
            )
        ),
    ];
    if (depth === 0 && mayBuildRepository(command, workspace, actions)) {
        actions.push(notReusable({ tool: "bash", verb: "unknown", executable: "git" }));
    }
    if (depth === 0 && writesThroughCopy(command, actions)) {
        actions.push(notReusable({ tool: "bash", verb: "unknown", executable: "cp" }));
    }
    if (depth === 0 && copiesProjectEnv(command, workspace, homeDirectory, targetPath)) {
        return known(actions.map(asSecretCopy));
    }
    return known(actions);
}

// Turns the refused read of the copied `.env` into the one the person is asked about.
function asSecretCopy(action: PermissionAction): PermissionAction {
    return action.verb === "read" && action.path !== undefined
        ? notReusable({ ...action, secretCopy: true })
        : action;
}

// Variables that change how output looks and nothing about what runs.
const INERT_VARIABLES = new Set([
    "CI", "COLUMNS", "FORCE_COLOR", "LANG", "LINES", "NODE_ENV", "NO_COLOR",
    "RUST_BACKTRACE", "TERM", "TZ",
]);
const INERT_VARIABLE_PATTERN = /^LC_\w+$/;

function isInertVariable(name: string): boolean {
    return INERT_VARIABLES.has(name) || INERT_VARIABLE_PATTERN.test(name);
}

// Values under which these variables pick no program: `cat` or nothing for a
// pager, and a plain switch for DEBUG.
const HARMLESS_VALUES: Readonly<Record<string, readonly string[]>> = {
    PAGER: ["", "cat"],
    GIT_PAGER: ["", "cat"],
    DEBUG: ["", "0", "1", "false", "true"],
};

function isHarmlessSetting(name: string, value: string | undefined): boolean {
    return isInertVariable(name)
        || (value !== undefined && HARMLESS_VALUES[name]?.includes(value) === true);
}

// The marker that keeps a command with unknown shell state from being known.
const SHELL_STATE_MARKER = "shell_state";

// The marker for a variable that picks the program or code that runs. Readonly
// refuses it, unlike the shell state marker.
const LOOKUP_STATE_MARKER = "lookup_state";
const LOOKUP_VARIABLE_PATTERN = /^(PATH|BASH_ENV|ENV|LD_\w*|DYLD_\w*|GIT_\w*)$/;

// Read-only programs that take configuration, and through it a program to run,
// from many variables: NODE_OPTIONS, PYTHONPATH, RIPGREP_CONFIG_PATH, HOME.
const VARIABLE_CONFIGURED_PROGRAMS = new Set(["bash", "git", "npm", "pip", "rg", "sh", "zsh"]);

// `env` options that change only which variables are set. Others split a string
// into a command, search another path or change directory.
const ENV_VARIABLE_OPTION = /^(?:-|-i|-u\w*|-0|--|--ignore-environment|--unset(?:=\w+)?|--null)$/;

function isShellStateMarker(action: PermissionAction): boolean {
    return action.tool === "bash"
        && action.verb === "unknown"
        && action.executable === SHELL_STATE_MARKER;
}

const SHELL_STATE_COMMANDS = new Set([
    ".", "alias", "enable", "hash", "read", "shopt", "source",
]);

function changesShellState(script: ParsedBashScript): boolean {
    return script.declares
        || script.assignments.some((assignment) =>
            assignment.loop === true
                ? !/[a-z]/.test(assignment.name) && !isInertVariable(assignment.name)
                : !assignment.prefix
                    || !assignment.literal
                    || !isHarmlessSetting(assignment.name, assignment.value)
        )
        || script.commands.some((command) => {
            const index = simpleCommandExecutableIndex(command.words);
            const name = command.words[index] ?? "";
            const written = writtenProgram(command, index);
            if (written === undefined) {
                return false;
            }
            return SHELL_STATE_COMMANDS.has(name)
                || (name === "printf" && command.words[index + 1] === "-v")
                || envChangesState(command.written.slice(0, written));
        });
}

// True when a variable that picks the program or code that runs is set, by
// an assignment, a loop, or a word before the program such as `env NAME=value`.
function changesLookupState(script: ParsedBashScript): boolean {
    const configures = script.commands.some(({ words }) =>
        VARIABLE_CONFIGURED_PROGRAMS.has(executableName(words))
    );
    const picksCode = (name: string) =>
        LOOKUP_VARIABLE_PATTERN.test(name) || (configures && !isInertVariable(name));
    return script.assignments.some(({ name, value, prefix, loop }) =>
        picksCode(name)
        && !(prefix && isHarmlessSetting(name, value))
        && !(loop === true && /[a-z]/.test(name))
    )
        || script.commands.some((command) => {
            const index = simpleCommandExecutableIndex(command.words);
            const written = writtenProgram(command, index);
            const prefix = command.written.slice(0, written);
            const env = prefix.findIndex(({ value }) => value !== undefined && basename(value) === "env");
            return written !== undefined && prefix.some(({ source, value }, at) => {
                const assigned = /^["']?([A-Za-z_]\w*)=/.exec(source)?.[1];
                // A word before the program is a setting of its own only after `env`;
                // the plain assignments were judged above.
                return assigned !== undefined
                    ? picksCode(assigned)
                        && !isHarmlessSetting(assigned, value?.slice(assigned.length + 1))
                    : env !== -1 && at > env && value?.startsWith("-") === true
                        && !ENV_VARIABLE_OPTION.test(value);
            });
        });
}

// `env` before the program: an option or a variable it sets counts too.
function envChangesState(prefix: readonly BashWord[]): boolean {
    const env = prefix.findIndex(({ value }) =>
        value !== undefined && basename(value) === "env"
    );
    return env !== -1 && prefix.slice(env + 1).some(({ source, value }) => {
        const assigned = /^["']?([A-Za-z_]\w*)=/.exec(source)?.[1];
        return assigned === undefined
            ? value === undefined || value.startsWith("-")
            : value === undefined
                || !isHarmlessSetting(assigned, value.slice(assigned.length + 1));
    });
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
    for (const command of commands) {
        const executableIndex = simpleCommandExecutableIndex(command.words);
        const executable = basename(command.words[executableIndex] ?? "");
        const written = writtenProgram(command, executableIndex);
        if (!NESTED_SHELLS.has(executable) || written === undefined) {
            continue;
        }
        const { payload } = shellScript(command.written.slice(written + 1));
        if (payload !== undefined) {
            payloads.push(payload);
        }
    }
    return payloads;
}

const NESTED_SHELLS = new Set(["bash", "sh", "zsh"]);

// A shell reads a script from its arguments or input, so no grant on it may
// allow what that script runs. A literal `bash -c` still judges its payload.
const SHELL_PROGRAMS = new Set([
    "ash", "bash", "csh", "dash", "fish", "ksh", "rbash", "sh", "tcsh", "zsh",
]);

function isShellProgram(executable: string): boolean {
    return SHELL_PROGRAMS.has(executable.replaceAll("\\", "").toLowerCase());
}

function executableName(words: readonly string[]): string {
    return basename(words[simpleCommandExecutableIndex(words)] ?? "");
}

const SYSTEM_PROGRAM_PATH = /^\/(?:usr\/)?s?bin\/([^/]+)$/;

// The bare name of a program named by a system directory, or undefined.
function systemProgramName(program: string): string | undefined {
    const name = SYSTEM_PROGRAM_PATH.exec(program)?.[1];
    return name === undefined || name === "." || name === ".." ? undefined : name;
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
    const actions = programActions(
        command,
        executableIndex,
        executable,
        workspace,
        workingDirectory,
        homeDirectory,
        targetPath,
    );
    const written = writtenProgram(command, executableIndex);
    const args = written === undefined ? [] : command.written.slice(written + 1);
    const program = words[executableIndex] ?? "";
    // The basename keeps deny rules matching; the added action keeps anything
    // that knows the bare name from covering a file that only shares it.
    const pathQualified = program.includes("/") && systemProgramName(program) === undefined
        ? [notReusable({ tool: "bash", verb: "unknown", executable: program })]
        : [];
    // Words drop non-literals, so the word read as the program may not be it.
    const unnamed = executable.length > 0
        && written !== undefined
        && runsUnnamed(command.written.slice(0, written));
    const hidden = hidesFlag(executable, args);
    const globbed = globHidesFlag(executable, args);
    // A literal payload is judged as its own commands, so the shell is not a step of its own.
    const judgedByPayload = !unnamed
        && written !== undefined
        && NESTED_SHELLS.has(executable)
        && shellScript(args).payload !== undefined;
    return [
        ...secretReadActions(
            command,
            executableIndex,
            executable,
            workspace,
            workingDirectory,
            homeDirectory,
            targetPath,
        ),
        ...(hidden
            ? [notReusable({ tool: "bash", verb: "unknown", executable })]
            : judgedByPayload
            ? []
            : unnamed
                || runsAnotherCommand(executable, words.slice(executableIndex + 1))
                || isShellProgram(executable)
            ? actions.map(notReusable)
            : pathQualified.length > 0 || globbed
            ? actions.map(notReusable)
            : actions),
        ...(globbed ? [notReusable({ tool: "bash", verb: "unknown", executable })] : []),
        ...pathQualified,
        ...redirects,
    ];
}

// Programs that print or copy the contents of the files they are given.
const FILE_READING_PROGRAMS = new Set([
    "cat", "tac", "head", "tail", "less", "more", "grep", "egrep", "fgrep", "rg",
    "sed", "awk", "gawk", "cut", "sort", "uniq", "nl", "paste", "strings",
    "xxd", "od", "hexdump", "base64", "diff", "cmp", "comm", "bat", "jq", "yq",
    "cp", "mv",
]);

interface PatternFirstOptions {
    // Short letters and long names whose value is the next word.
    readonly short: string;
    readonly long: readonly string[];
    // Options that supply the pattern or program, so every operand is a file.
    readonly source: string;
    readonly sourceLong: readonly string[];
    // Long options followed by two value words.
    readonly pairs?: readonly string[];
}

// The first operand of these programs is a pattern or program text, not a file.
const PATTERN_FIRST_PROGRAMS: Readonly<Record<string, PatternFirstOptions>> = (() => {
    const grep: PatternFirstOptions = {
        short: "ABCefmdD",
        long: ["after-context", "before-context", "context", "regexp", "file", "max-count",
            "directories", "devices", "include", "exclude", "exclude-from", "exclude-dir",
            "label", "binary-files"],
        source: "ef",
        sourceLong: ["regexp", "file"],
    };
    const rg: PatternFirstOptions = {
        short: "ABCefgmtTjMEdr",
        long: ["after-context", "before-context", "context", "regexp", "file", "glob", "iglob",
            "max-count", "type", "type-not", "threads", "max-columns", "encoding", "max-depth",
            "replace", "type-add", "ignore-file", "sort", "sortr", "pre", "pre-glob", "colors",
            "context-separator", "path-separator", "max-filesize"],
        source: "ef",
        sourceLong: ["regexp", "file"],
    };
    const sed: PatternFirstOptions = {
        short: "efl",
        long: ["expression", "file", "line-length"],
        source: "ef",
        sourceLong: ["expression", "file"],
    };
    const awk: PatternFirstOptions = {
        short: "fvFe",
        long: ["file", "assign", "field-separator", "source"],
        source: "fe",
        sourceLong: ["file", "source"],
    };
    const jq: PatternFirstOptions = {
        short: "fL",
        long: ["from-file", "indent"],
        source: "f",
        sourceLong: ["from-file"],
        pairs: ["arg", "argjson", "slurpfile", "rawfile"],
    };
    return { grep, egrep: grep, fgrep: grep, rg, sed, awk, gawk: awk, jq, yq: jq };
})();

// The operands of a pattern-first program that can be files. A value word is
// not an operand, and the first operand is the pattern unless an option gave
// it. An option not listed is read as a flag without a value.
function fileOperands(executable: string, words: readonly string[]): readonly string[] {
    const options = PATTERN_FIRST_PROGRAMS[executable];
    if (options === undefined) {
        return words.filter((word) => !(word.startsWith("-") && word.length > 1));
    }
    const operands: string[] = [];
    let patternFromOption = false;
    let skip = 0;
    let afterDashes = false;
    for (const word of words) {
        if (skip > 0) {
            skip--;
        } else if (afterDashes || !word.startsWith("-") || word.length === 1) {
            operands.push(word);
        } else if (word === "--") {
            afterDashes = true;
        } else if (word.startsWith("--")) {
            const [name = "", ...attached] = word.slice(2).split("=");
            patternFromOption ||= options.sourceLong.includes(name);
            if (attached.length === 0) {
                skip = options.pairs?.includes(name) ? 2 : options.long.includes(name) ? 1 : 0;
            }
        } else {
            const letters = word.slice(1);
            for (const [at, letter] of [...letters].entries()) {
                if (options.short.includes(letter)) {
                    patternFromOption ||= options.source.includes(letter);
                    skip = at === letters.length - 1 ? 1 : 0;
                    break;
                }
            }
        }
    }
    return patternFromOption ? operands : operands.slice(1);
}

const COMPUTED_WORD = "\0";

// The files whose contents a git command prints, including `REV:path`.
function gitFileOperands(args: readonly string[]): readonly string[] {
    const at = gitSubcommandIndex(args, 0);
    const subcommand = args[at] ?? "";
    const rest = args.slice(at + 1);
    if (!["blame", "cat-file", "config", "diff", "grep", "log", "show", "stash"].includes(subcommand)) {
        return [];
    }
    const showsPatch = rest.some((word) => /^(?:--patch.*|-[a-zA-Z]*[pu])$/.test(word));
    if ((subcommand === "log" || subcommand === "stash") && !showsPatch) {
        return [];
    }
    const operands = subcommand === "grep" ? fileOperands("grep", rest) : rest;
    return operands.map((word) =>
        word.startsWith("--") ? word.slice(word.indexOf("=") + 1) : word.slice(word.lastIndexOf(":") + 1)
    );
}

// The read tool refuses secret files, so a command that reads one gets a read
// action with the path, which the same deny rules match. Only names the rules
// match are listed, so other reads keep their pathless action. A path built by
// the shell is not seen.
function secretReadActions(
    command: BashCommand,
    executableIndex: number,
    executable: string,
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    // A computed or empty word keeps its place, so it can still be the pattern.
    const program = writtenProgram(command, executableIndex);
    const args = program === undefined
        ? []
        : command.written.slice(program + 1).map(({ value, source }) =>
            value ?? homeWord(source) ?? COMPUTED_WORD
        );
    const operands = executable === "git" ? gitFileOperands(args) : fileOperands(executable, args);
    // cp and mv write their last operand unless -t names the directory.
    const copies = executable === "cp" || executable === "mv";
    const namesDirectory = command.words.some((word) =>
        word === "-t" || word.startsWith("--target-directory")
    );
    const read = FILE_READING_PROGRAMS.has(executable) || executable === "git"
        ? copies && !namesDirectory ? operands.slice(0, -1) : operands
        : [];
    const inputs = command.redirects.flatMap(({ operator, target }) =>
        operator === "<" && target !== undefined ? [target] : []
    );
    const recursive = copies || RECURSIVE_SEARCH_PROGRAMS.has(executable);
    const isSecretPlaceRead = (path: string): boolean =>
        isInSecretPlace(path) || (recursive && isSecretFolder(path, homeDirectory));
    const opens = (word: string): string | undefined =>
        openedPlace(word, workingDirectory, homeDirectory, targetPath);
    return [...read, ...inputs].flatMap((target) => {
        if (target === COMPUTED_WORD) {
            return [];
        }
        const written = writtenPlace(target, workingDirectory, homeDirectory);
        const opened = openedPlace(target, workingDirectory, homeDirectory, targetPath)
            ?? written;
        // A link can put a secret behind a plain name, or a plain file behind a
        // secret one, so both are checked and either makes this a secret read.
        const secretPlace = isSecretPlaceRead(written) || isSecretPlaceRead(opened);
        if (!secretPlace && !namesSecretFile(target) && !namesSecretFile(opened)) {
            return [];
        }
        return [...new Set([written, opened])].map((path) => ({
            tool: "bash",
            verb: "read" as const,
            path,
            executable,
            ...(secretPlace ? { secretPlace: true as const } : {}),
            ...pathPlacement(path, workspace, { addedFolders: targetPath.addedFolders }),
        }));
    });
}

// True when the whole command is a `cp` that leaves a project `.env` a project
// `.env`, so the only file it reads is that one.
function copiesProjectEnv(
    command: string,
    workspace: string,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): boolean {
    const copy = loneCopy(command);
    if (copy === undefined) {
        return false;
    }
    const directory = resolve(workspace);
    const written = writtenPlace(copy.source, directory, homeDirectory);
    if (basename(written) !== ".env") {
        return false;
    }
    const source = openedPlace(copy.source, directory, homeDirectory, targetPath);
    const destination = openedPlace(copy.destination, directory, homeDirectory, targetPath);
    return source !== undefined && destination !== undefined && keepsProjectEnv(
        { written, opened: source },
        { word: copy.destination, opened: destination },
        workspace,
    );
}

// Where an operand leads once links are followed. A glob is followed only
// through the folders written before it, so links it matches are not seen.
function openedPlace(
    target: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): string | undefined {
    if (hasUnresolvedExpansion(target)) {
        return undefined;
    }
    const parts = target.split("/");
    const glob = parts.findIndex(hasShellExpansion);
    const plain = glob === -1 ? parts : parts.slice(0, glob);
    const folder = plain.join("/") || (target.startsWith("/") ? "/" : ".");
    const requested = requestedShellTarget(folder, workingDirectory, homeDirectory);
    const real = requested === undefined ? undefined : targetPath.resolve(requested);
    return real === undefined || glob === -1 ? real : join(real, ...parts.slice(glob));
}

// Programs that take every file of a folder they are given.
const RECURSIVE_SEARCH_PROGRAMS = new Set(["grep", "egrep", "fgrep", "rg", "diff"]);

// The path an operand names, globs included, without asking the file system.
function writtenPlace(
    target: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
): string {
    const path = target === "~" || target.startsWith("~/")
        ? `${homeDirectory}${target.slice(1)}`
        : target;
    return workingDirectory === undefined || path.startsWith("~")
        ? normalize(path)
        : resolve(workingDirectory, path);
}

// `$HOME/notes` and `"$HOME/notes"` are common ways to write `~/notes`.
function homeWord(source: string): string | undefined {
    const place = /^("?)\$(?:HOME|\{HOME\})((?:\/[^"'$`\\\s]*)?)\1$/.exec(source)?.[2];
    return place === undefined ? undefined : `~${place}`;
}

function namesSecretFile(path: string): boolean {
    return SECRET_FILE_GLOBS.some((glob) =>
        pathBasenameMatchesGlob(glob, path)
    );
}

function notReusable(action: PermissionAction): PermissionAction {
    return { ...action, reusable: false };
}

// The place in `written` of the word `words[index]` came from.
function writtenProgram(
    command: BashCommand,
    index: number,
): number | undefined {
    let seen = 0;
    for (const [at, { value }] of command.written.entries()) {
        if (value !== undefined && value.length > 0 && seen++ === index) {
            return at;
        }
    }
    return undefined;
}

// True when a word before the program is computed and is not one `env` assigns.
function runsUnnamed(prefix: readonly BashWord[]): boolean {
    let afterEnv = false;
    for (const { source, value } of prefix) {
        if (value !== undefined) {
            afterEnv ||= basename(value) === "env";
        } else if (!afterEnv || !/^"?[A-Za-z_]\w*=/.test(source)) {
            return true;
        }
    }
    return false;
}

interface ShellWordShape {
    // The text up to the first part the shell expands.
    readonly prefix: string;
    // An unquoted expansion or brace list can become several words.
    readonly splits: boolean;
    readonly globs: boolean;
    readonly expands: boolean;
}

function shellWordShape(source: string): ShellWordShape {
    let prefix = "";
    let quote = "";
    let splits = false;
    let globs = false;
    let expands = false;
    const braces = /\{[^{}]*(,|\.\.)[^{}]*\}/.test(source);
    for (let index = 0; index < source.length; index += 1) {
        const char = source[index]!;
        if (quote !== "'" && char === "\\") {
            index += 1;
            if (!expands && !globs) prefix += source[index] ?? "";
        } else if (char === quote) {
            quote = "";
        } else if (quote === "" && (char === "'" || char === '"')) {
            quote = char;
        } else if (quote !== "'" && (char === "$" || char === "`")) {
            expands = true;
            splits ||= quote === "" && source[index + 1] !== "'";
        } else if (quote === "" && char === "{" && braces) {
            globs = true;
            splits = true;
        } else if (quote === "" && "*?[".includes(char)) {
            globs = true;
        } else if (!expands && !globs) {
            prefix += char;
        }
    }
    return { prefix, splits, globs, expands };
}

const VALUE_PREDICATES = new Set([
    "-name", "-iname", "-path", "-ipath", "-regex", "-iregex", "-newer",
    "-type", "-user", "-group", "-size", "-mtime", "-mmin", "-maxdepth",
    "-mindepth", "-perm", "-e", "--extension", "-t", "--type", "-d",
    "--max-depth", "-E", "--exclude",
]);

const FLAG_HIDING_PROGRAMS = new Set(["find", "gfind", "fd", "fdfind"]);

const FIND_FLAGS_THAT_RUN = [
    "-exec", "-execdir", "-ok", "-okdir", "-delete",
    "-fls", "-fprint", "-fprint0", "-fprintf",
];
const FD_FLAGS_THAT_RUN = ["-x", "-X", "--exec", "--exec-batch"];

function flagNamesThatRun(executable: string): readonly string[] {
    return executable.replaceAll("\\", "").toLowerCase().includes("fd")
        ? FD_FLAGS_THAT_RUN
        : FIND_FLAGS_THAT_RUN;
}

// True when an unquoted glob can expand to one of the names. A word the
// function cannot read as a plain glob counts as a match.
function globCanMatch(source: string, names: readonly string[]): boolean {
    if (/['"\\$`{]/.test(source)) {
        return true;
    }
    let pattern = "";
    for (let index = 0; index < source.length; index += 1) {
        const char = source[index]!;
        if (char === "*") {
            pattern += ".*";
        } else if (char === "?") {
            pattern += ".";
        } else if (char === "[") {
            const end = source.indexOf("]", index + 2);
            if (end === -1) {
                return true;
            }
            const body = source.slice(index + 1, end).replace(/^!/, "^");
            pattern += `[${body.replaceAll("\\", "\\\\")}]`;
            index = end;
        } else {
            pattern += escapeRegExpText(char);
        }
    }
    const matcher = new RegExp(`^${pattern}$`);
    return names.some((name) => matcher.test(name));
}

function escapeRegExpText(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// True when an argument of find or fd may be a flag that the words do not show.
function hidesFlag(executable: string, args: readonly BashWord[]): boolean {
    if (!FLAG_HIDING_PROGRAMS.has(executable.replaceAll("\\", "").toLowerCase())) {
        return false;
    }
    return args.some(({ source }, index) => {
        const { prefix, splits, globs, expands } = shellWordShape(source);
        if (splits) {
            return true;
        }
        const flagLike = prefix.startsWith("-");
        if (globs || expands) {
            if (!VALUE_PREDICATES.has(args[index - 1]?.value ?? "")) {
                return flagLike || prefix === "";
            }
            // A value takes one word, so the words a glob expands to after
            // the first are read as flags when one of them is a flag's name.
            return globs && !expands
                && globCanMatch(source, flagNamesThatRun(executable));
        }
        const quoted = /^'[^']*'$|^"[^"\\]*"$/.test(source);
        return flagLike && !quoted && source !== prefix;
    });
}

const GLOB_SENSITIVE_PROGRAMS = new Set(["cp", "git", "mv", "pip", "rg", "sed", "sort"]);

// True when an unquoted glob may expand to a file whose name is an option, such
// as `--pre=sh` or, for sed, `-e` and a script. Only sed takes a whole program
// in a name with any ending; elsewhere the option ends the name, so `*.ts` is
// safe. `./*` and a glob after `--` are safe everywhere.
function globHidesFlag(executable: string, args: readonly BashWord[]): boolean {
    if (!GLOB_SENSITIVE_PROGRAMS.has(executable)) {
        return false;
    }
    const end = args.findIndex(({ value }) => value === "--");
    return args.slice(0, end === -1 ? undefined : end).some(({ source }) => {
        const { prefix, globs } = shellWordShape(source);
        return globs && (prefix === "" || prefix.startsWith("-"))
            && (executable === "sed" || /[*?\]}]$/.test(source));
    });
}

// Short options of fd that take the rest of their cluster as a value.
const FD_VALUE_OPTIONS = new Set(["c", "d", "E", "e", "j", "o", "S", "t"]);

function isFdExecFlag(word: string): boolean {
    if (word.startsWith("--")) {
        return /^--exec(-batch)?(=|$)/.test(word);
    }
    if (!word.startsWith("-")) {
        return false;
    }
    for (const letter of word.slice(1)) {
        if (letter === "x" || letter === "X") return true;
        if (FD_VALUE_OPTIONS.has(letter)) return false;
    }
    return false;
}

interface ShellScriptArgument {
    // False when the shell decides which script or option is read.
    readonly plain: boolean;
    readonly payload?: string;
}

function shellScript(args: readonly BashWord[]): ShellScriptArgument {
    const plain = ({ source, value }: BashWord): boolean =>
        value !== undefined && (/^['"]/.test(source) || !source.includes("\\"));
    const flag = args.findIndex((word) =>
        plain(word) && /^-[^-]*c/.test(word.value!)
    );
    if (flag !== -1) {
        let at = flag + 1;
        while (/^[-+]/.test(args[at]?.value ?? "")) at += 1;
        const script = args[at];
        return args.slice(0, at + 1).every(plain)
            ? { plain: true, ...(script === undefined ? {} : { payload: script.value! }) }
            : { plain: false };
    }
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index]!;
        if (!plain(word)) {
            return { plain: false };
        }
        if (/^[-+][oO]$/.test(word.value!)) {
            index += 1;
        } else if (!/^[-+]/.test(word.value!)) {
            break;
        }
    }
    return { plain: true };
}

// Programs that run a command or script taken from their arguments or input.
const COMMAND_WRAPPERS = new Set([
    ".", "arch", "ash", "busybox", "caffeinate", "chronic", "chroot", "chrt",
    "csh", "dash", "doas", "eval", "exec", "expect", "fakeroot", "fish",
    "flock", "genv", "gnice", "gnohup", "gstdbuf", "gtimeout", "gxargs",
    "ionice", "ksh", "ltrace", "nice", "nohup", "nsenter", "numactl",
    "parallel", "pkexec", "prlimit", "rbash", "runuser", "sandbox-exec",
    "script", "setsid", "sg", "source", "ssh-agent", "stdbuf", "strace",
    "su", "sudo", "sudoedit", "taskset", "tcsh", "time", "timeout", "trap",
    "unbuffer", "unshare", "watch", "xargs", "xcrun",
]);

const EXEC_FLAGS: Readonly<Record<string, readonly string[]>> = {
    find: ["-exec", "-execdir", "-ok", "-okdir"],
    gfind: ["-exec", "-execdir", "-ok", "-okdir"],
};

const EXEC_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
    direnv: ["exec"],
    mise: ["exec", "x"],
};

function runsAnotherCommand(
    executable: string,
    args: readonly string[],
): boolean {
    // `\sudo` runs sudo, and macOS finds it under any case.
    const name = executable.replaceAll("\\", "").toLowerCase();
    if (COMMAND_WRAPPERS.has(name)) {
        return true;
    }
    if (name === "fd" || name === "fdfind") {
        return args.some(isFdExecFlag);
    }
    if (name === "mapfile" || name === "readarray") {
        return args.some((word) => /^-[^-]*C/.test(word));
    }
    if (
        Object.hasOwn(EXEC_SUBCOMMANDS, name)
        && args.some((word) => EXEC_SUBCOMMANDS[name]!.includes(word))
    ) {
        return true;
    }
    const flags = Object.hasOwn(EXEC_FLAGS, name) ? EXEC_FLAGS[name]! : [];
    return args.some((word) => flags.includes(word));
}

function programActions(
    command: BashCommand,
    executableIndex: number,
    executable: string,
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    const { words } = command;
    if (executable.length === 0) {
        return [{ tool: "bash", verb: "unknown" }];
    }
    if (executable === "git") {
        return gitActions(
            command,
            executableIndex,
            workspace,
            workingDirectory,
            homeDirectory,
            targetPath,
        );
    }
    if (executable === "rm") {
        const removed = rmActions(
            words,
            executableIndex,
            workspace,
            workingDirectory,
            homeDirectory,
            targetPath,
        );
        // A computed argument is missing from the targets.
        return command.hasNonLiteralWords
            ? [...removed, notReusable({ tool: "bash", verb: "unknown", executable })]
            : removed;
    }
    const writeCommand = FILE_WRITE_COMMANDS[executable];
    if (writeCommand !== undefined) {
        if (command.hasNonLiteralWords) {
            return [notReusable({ tool: "bash", verb: "unknown", executable })];
        }
        return writeCommandActions(
            writeCommand,
            words,
            executableIndex,
            executable,
            workspace,
            workingDirectory,
            homeDirectory,
            targetPath,
        );
    }
    if (executable === "test" || executable === "printf") {
        const program = writtenProgram(command, executableIndex);
        const args = program === undefined ? [] : command.written.slice(program + 1);
        if (!(executable === "test" ? testsOnly(args) : printsOnly(args))) {
            return [notReusable({ tool: "bash", verb: "unknown", executable })];
        }
        if (executable === "test") {
            return [{ tool: "bash", verb: "read", executable }];
        }
    }
    const readOnlyClassifier = READ_ONLY_COMMANDS[executable];
    if (
        readOnlyClassifier !== undefined
        && wordsCanBeChecked(command, executableIndex, readOnlyClassifier)
        && readOnlyClassifier(literalArguments(command, executableIndex))
    ) {
        return [{ tool: "bash", verb: "read", executable }];
    }
    if (REDIRECT_ONLY_COMMANDS.has(executable)) {
        // With a redirect, the redirect actions describe the whole effect.
        return command.redirects.some(isWritingRedirect)
            ? []
            : [{ tool: "bash", verb: "read", executable }];
    }
    return [{ tool: "bash", verb: "unknown", executable }];
}

const TEST_BINARY_OPERATOR = /^(?:=|==|!=|<|>|-(?:eq|ne|lt|le|gt|ge|nt|ot|ef))$/;

// `$NAME` or `${NAME}`, quoted or not, with any text around it.
const PLAIN_VARIABLE_WORD = /^(?:[^$`]|\$[A-Za-z_]\w*|\$\{[A-Za-z_]\w*\})*$/;

// `test -v` and `-R` take a variable name, and bash runs a `$(...)` found in the
// subscript of one. A computed word passes where it cannot be either flag, or
// is a plain variable; suppliesOperand covers one the script itself sets.
function testsOnly(args: readonly BashWord[]): boolean {
    if (args.some(({ value }) => value === "-v" || value === "-R")) {
        return false;
    }
    if (args.every(({ source, value }) => value !== undefined || PLAIN_VARIABLE_WORD.test(source))) {
        return true;
    }
    if (args.some(({ source }) => shellWordShape(source).splits)) {
        return false;
    }
    const tested = args[0]?.value === "!" ? args.slice(1) : args;
    return tested.length === 1
        || (tested.length === 2 && tested[0]?.value !== undefined)
        || (tested.length === 3 && TEST_BINARY_OPERATOR.test(tested[1]?.value ?? ""));
}

// `printf -v NAME` assigns a variable, and evaluates a subscript in NAME.
function printsOnly(args: readonly BashWord[]): boolean {
    const [format] = args;
    if (format === undefined) return true;
    if (format.value !== undefined) return !format.value.startsWith("-v");
    const { prefix } = shellWordShape(format.source);
    return PLAIN_VARIABLE_WORD.test(format.source) || (prefix !== "" && !prefix.startsWith("-"));
}

// True when `test` or `printf` takes a plain variable where a flag may be, in a
// script that gives some variable its text.
function suppliesOperand(command: BashCommand): boolean {
    const index = simpleCommandExecutableIndex(command.words);
    const name = basename(command.words[index] ?? "");
    const program = writtenProgram(command, index);
    if (program === undefined || (name !== "test" && name !== "printf")) {
        return false;
    }
    const args = command.written.slice(program + 1);
    if (name === "printf") {
        const [format] = args;
        return format !== undefined && format.value === undefined
            && /^-?$/.test(shellWordShape(format.source).prefix.slice(0, 2));
    }
    return args.filter(({ value }) => value === undefined).length > 1
        || args.some(({ source }) => shellWordShape(source).splits);
}

// The arguments as the program gets them; `words` leaves out empty ones.
function literalArguments(command: BashCommand, executableIndex: number): readonly string[] {
    const program = writtenProgram(command, executableIndex);
    return program === undefined
        ? []
        : command.written.slice(program + 1).flatMap(({ value }) => value === undefined ? [] : [value]);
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
    ">|",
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
            actions.push(notReusable({
                tool: "bash",
                verb: "unknown",
                executable: "shell_redirect",
            }));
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
        const written = shellPathAction(
            "write",
            redirect.target,
            "shell_redirect",
            workspace,
            workingDirectory,
            homeDirectory,
            targetPath,
        );
        actions.push(written.path === undefined ? notReusable(written) : written);
    }
    return actions;
}

function gitActions(
    command: BashCommand,
    executableIndex: number,
    workspace: string,
    workingDirectory: string | undefined,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): readonly PermissionAction[] {
    const { words, hasNonLiteralWords } = command;
    const unread = notReusable({ tool: "bash", verb: "unknown", executable: "git" });
    const program = writtenProgram(command, executableIndex);
    const args = program === undefined ? [] : command.written.slice(program + 1);
    const at = gitSubcommandPosition(args);
    if (at === undefined) {
        return [unread];
    }
    const subcommandIndex = gitSubcommandIndex(words, executableIndex + 1);
    const subcommand = args[at]?.value ?? "";
    // A grant or routine allow never covers git running a program of someone
    // else's choosing, or running in a repository outside the workspace.
    const startsProgram = gitStartsProgram(
        subcommand,
        args.slice(0, at),
        args.slice(at + 1),
        workingDirectory,
        (target, directory) => insideWorkspace(
            target,
            directory,
            workspace,
            homeDirectory,
            targetPath,
        ),
        (target, directory) => resolveShellTarget(target, directory, homeDirectory),
        workspace,
    );
    const computed = hidesArgument(args.slice(at + 1)) || startsProgram;
    if (subcommand === "commit") {
        const commit: PermissionAction = {
            tool: "bash",
            verb: "write",
            operation: "git.commit",
            executable: "git",
        };
        // The routine commit allow must not be the only answer.
        return computed ? [notReusable(commit), unread] : [commit];
    }
    const networkOperation = NETWORK_GIT_OPERATIONS.get(subcommand)
        ?? (subcommand === "remote" && args[at + 1]?.value === "update"
            ? "git.remote_update"
            : undefined);
    if (networkOperation !== undefined) {
        const action: PermissionAction = {
            tool: "bash",
            verb: "unknown",
            operation: networkOperation,
            executable: "git",
        };
        return [computed ? notReusable(action) : action];
    }
    const readOnlyClassifier = Object.hasOwn(GIT_READ_SUBCOMMANDS, subcommand)
        ? GIT_READ_SUBCOMMANDS[subcommand]
        : undefined;
    if (
        readOnlyClassifier !== undefined
        && !hasNonLiteralWords
        && !startsProgram
        && writesNoOutputFile(words.slice(subcommandIndex + 1))
        && readOnlyClassifier(words.slice(subcommandIndex + 1))
    ) {
        return [{ tool: "bash", verb: "read", executable: "git" }];
    }
    return startsProgram
        ? [unread]
        : [{ tool: "bash", verb: "unknown", executable: "git" }];
}

// Long options, by subcommand, that name a program for git to run or skip the
// repository's hooks. Git accepts any unambiguous start of a long option, so
// a start of one of these counts too.
const GIT_PROGRAM_LONG_OPTIONS: Readonly<Record<string, readonly string[]>> = {
    commit: ["no-verify"],
    push: ["no-verify", "receive-pack", "exec"],
    pull: ["no-verify", "upload-pack"],
    fetch: ["upload-pack"],
    "ls-remote": ["upload-pack", "exec"],
    clone: ["upload-pack", "template", "config"],
};

// Short options that take the rest of their cluster as a value.
const GIT_COMMIT_VALUE_OPTIONS = "mFCctuS";

// True when `cluster`, such as `-nm`, holds the short option before a value.
function clusterHasOption(cluster: string, options: string, valueOptions: string): boolean {
    for (const letter of cluster.slice(1)) {
        if (options.includes(letter)) return true;
        if (valueOptions.includes(letter)) return false;
    }
    return false;
}

// True when the command makes git start a program the command line names,
// skip hooks, or work in a repository whose config the workspace does not own.
function gitStartsProgram(
    subcommand: string,
    globalOptions: readonly BashWord[],
    options: readonly BashWord[],
    workingDirectory: string | undefined,
    insideWorkspace: (target: string, directory: string | undefined) => boolean,
    resolveTarget: (target: string, directory: string | undefined) => string | undefined,
    workspace: string,
): boolean {
    let directory = workingDirectory;
    let namesGitDirectory = false;
    for (const [index, { value }] of globalOptions.entries()) {
        if (value === undefined) {
            return true;
        }
        if (GIT_UNSAFE_GLOBAL_OPTIONS.some((flag) => matchesFlag(value, flag))) {
            return true;
        }
        const named = /^--(?:git-dir|work-tree)(?:=(.*))?$/.exec(value);
        if (value === "-C" || named !== null) {
            const target = value === "-C" || named?.[1] === undefined
                ? globalOptions[index + 1]?.value
                : named[1];
            if (target === undefined || !insideWorkspace(target, directory)) {
                return true;
            }
            if (value === "-C") {
                directory = resolveTarget(target, directory);
            } else if (value.startsWith("--git-dir")) {
                // Writes to a folder of any other name are not guarded, so its
                // config may name a program.
                if (basename(resolve(target)) !== ".git") {
                    return true;
                }
                namesGitDirectory = true;
            }
        }
    }
    if (directory === undefined || !insideWorkspace(".", directory)) {
        return true;
    }
    if (!namesGitDirectory && findsBareRepository(directory, workspace)) {
        return true;
    }
    const longOptions = GIT_PROGRAM_LONG_OPTIONS[subcommand] ?? [];
    const transport = subcommand === "remote" || NETWORK_GIT_OPERATIONS.has(subcommand);
    for (const { value } of options) {
        if (value === undefined) {
            continue;
        }
        if (value === "--") {
            break;
        }
        if (value.startsWith("--")) {
            const name = value.slice(2).split("=")[0]!;
            if (name.length > 0 && longOptions.some((option) => option.startsWith(name))) {
                return true;
            }
        } else if (value.startsWith("-") && value.length > 1) {
            if (
                subcommand === "commit"
                && clusterHasOption(value, "n", GIT_COMMIT_VALUE_OPTIONS)
            ) {
                return true;
            }
            // `-u` is the upload program and `-c` a config entry; the rest of a cluster is a value.
            if (subcommand === "clone" && clusterHasOption(value, "uc", "bojl")) {
                return true;
            }
        } else if (transport && /^[A-Za-z][\w+.-]*::/.test(value)) {
            // `ext::sh -c ...` and other remote helpers run what follows.
            return true;
        }
    }
    return false;
}

// Git also takes a plain folder that looks like a git directory for one, and a
// repository can ship such a folder with a config of its own.
function findsBareRepository(directory: string, workspace: string): boolean {
    const root = resolve(workspace);
    for (let folder = resolve(directory); ; folder = dirname(folder)) {
        if (existsSync(join(folder, ".git"))) {
            return false;
        }
        if (
            entryExists(join(folder, "HEAD"))
            && ["refs", "objects", "commondir"].some((name) => entryExists(join(folder, name)))
        ) {
            return basename(folder) !== ".git";
        }
        if (folder === root || folder === dirname(folder)) {
            return false;
        }
    }
}

// Git accepts a HEAD that is a dangling symlink.
function entryExists(path: string): boolean {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

// The folder check above sees the disk before the command runs, so a command
// that copies files or writes a HEAD and also runs git away from the root of a
// checkout may be building the repository it then reads.
function mayBuildRepository(
    command: string,
    workspace: string,
    actions: readonly PermissionAction[],
): boolean {
    if (!actions.some(({ executable, verb }) => executable === "git" && verb === "read")) {
        return false;
    }
    const builds = actions.some(({ executable, verb, path }) =>
        verb === "write"
        && (executable === "cp" || executable === "mv"
            || (path !== undefined && basename(path).toLowerCase() === "head"))
    );
    if (!builds) {
        return false;
    }
    const root = resolve(workspace);
    const elsewhere = command.replaceAll(
        new RegExp(`\\bcd\\s+(["']?)${escapeRegExpText(root)}/?\\1(?=\\s*(?:&&|;|\\n|$))`, "g"),
        "",
    );
    return !existsSync(join(root, ".git")) || /\bcd\b|-C/.test(elsewhere);
}

// Targets are resolved before the command runs, so a write to something the
// same command moved or copied there could follow a symlink that came with it.
function writesThroughCopy(
    command: string,
    actions: readonly PermissionAction[],
): boolean {
    const copiesLinks = /\bcp\b[^\n;|&]*\s-(?:[A-Za-z]*[rRaPd]|-[rapn])/.test(command);
    const placed = actions.filter(({ verb, path, executable }) =>
        verb === "write" && path !== undefined
        && (executable === "mv" || (executable === "cp" && copiesLinks))
    );
    return placed.some((copy) =>
        actions.some((action) =>
            action !== copy
            && (action.verb === "write" || action.verb === "delete")
            && action.path !== undefined
            && (action.path === copy.path || action.path.startsWith(`${copy.path}${sep}`))
        )
    );
}

function insideWorkspace(
    target: string,
    workingDirectory: string | undefined,
    workspace: string,
    homeDirectory: string,
    targetPath: ShellTargetPath,
): boolean {
    const place = shellPathAction(
        "write",
        target,
        "git",
        workspace,
        workingDirectory,
        homeDirectory,
        targetPath,
    );
    return place.scope === "workspace" && place.otherWorktree !== true;
}

// The place in `args` of the subcommand; undefined when the shell may put
// something else there.
function gitSubcommandPosition(args: readonly BashWord[]): number | undefined {
    let index = 0;
    while (index < args.length) {
        const { source, value } = args[index]!;
        const { splits, globs } = shellWordShape(source);
        if (value === undefined || splits || (globs && !/^['"]/.test(source))) {
            return undefined;
        }
        if (!value.startsWith("-")) {
            return index;
        }
        if (!isKnownGitGlobalOption(value)) {
            return undefined;
        }
        if (GIT_OPTIONS_WITH_VALUE.has(value)) {
            const next = args[index + 1];
            if (next === undefined || shellWordShape(next.source).splits) {
                return undefined;
            }
            index += 1;
        }
        index += 1;
    }
    return index;
}

const GIT_MESSAGE_FLAGS = /^(-[a-z]*[mF]|--message|--file|-C)$/;

// True when the shell may turn an argument into a flag or a target that the
// words do not show. A quoted value after a flag that takes one stays a value.
function hidesArgument(args: readonly BashWord[]): boolean {
    return args.some(({ source }, index) => {
        const { prefix, splits, globs, expands } = shellWordShape(source);
        if (splits) {
            return true;
        }
        if (!expands && !(globs && !/^['"]/.test(source))) {
            return false;
        }
        const longValue = /^--[\w-]+=/.test(prefix);
        return !longValue
            && !GIT_MESSAGE_FLAGS.test(args[index - 1]?.value ?? "")
            && (prefix === "" || prefix.startsWith("-"));
    });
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
    // A link carries a later write to the file it names.
    if (executable === "cp" && words.slice(executableIndex + 1).some(makesLink)) {
        return unknown;
    }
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

function makesLink(word: string): boolean {
    return word.startsWith("--")
        ? ["--link", "--symbolic-link"].some((flag) => mayBeFlag(word, flag))
        : /^-[^S]*[ls]/.test(word);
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
                    || (word.startsWith("--") && mayBeFlag(word, flag))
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
        : targetPath.resolve(requestedPath);
    return path === undefined
        ? { tool: "bash", verb: "unknown", executable }
        : {
            tool: "bash",
            verb,
            path,
            ...pathPlacement(path, workspace, { addedFolders: targetPath.addedFolders }),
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

// The session's own folder first, then the folders the user added.
type SessionWorkFolders = readonly [string, ...string[]];

function accidentGuardReason(
    toolCall: HookToolCall,
    folders: SessionWorkFolders,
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
        folders,
        homeDirectory,
        folders[0],
        0,
        work,
    );
}

function accidentGuardForBash(
    command: string,
    folders: SessionWorkFolders,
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
            folders,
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
    folders: SessionWorkFolders,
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
                    folders,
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
                    folders,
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
    folders: SessionWorkFolders,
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
                : folders.some((folder) => isWorkspaceOrAncestor(resolvedTarget, folder))
                    ? broadGlob
                        ? "the contents of the workspace or one of its ancestors"
                        : folders.some((folder) => resolvedTarget === resolve(folder))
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

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export type DevCommand = "dev:desktop" | "dev:tui";

export interface DevWorktreeSelection {
    readonly root: string;
    readonly args: string[];
    // True when named from the main checkout: the caller runs that worktree's own launcher.
    readonly named: boolean;
}

interface LinkedWorktree {
    readonly root: string;
    readonly branch: string | undefined;
    readonly modified: number;
}

interface PorcelainEntry {
    readonly path: string;
    readonly branch: string | undefined;
}

const MAX_LISTED_WORKTREES = 12;
const SHELL_SPECIAL = /[\s'"\\$`!&;|<>()[\]{}*?#~]/;

export function selectDevWorktree(
    args: readonly string[],
    cwd: string,
    command: DevCommand,
    platform: NodeJS.Platform = process.platform,
): DevWorktreeSelection {
    const topLevel = gitTopLevel(cwd);
    if (isLinkedWorktree(topLevel)) return { root: topLevel, args: [...args], named: false };

    const selectorIndex = args.findIndex((arg) => arg !== "" && !arg.startsWith("-"));
    const selector = selectorIndex === -1 ? undefined : args[selectorIndex];
    const worktrees = listLinkedWorktrees(cwd, topLevel);
    const matches = selector === undefined ? [] : matchingWorktrees(worktrees, selector, cwd);
    if (matches.length === 1) {
        return { root: matches[0]!.root, args: args.filter((_, index) => index !== selectorIndex), named: true };
    }
    if (matches.length > 1) throw new Error(ambiguousMessage(selector!, matches, command, platform));
    throw new Error(unselectedMessage({ selector, mainRoot: topLevel, command, platform, worktrees }));
}

// A path wins over a folder name, and a folder name over a branch name.
function matchingWorktrees(worktrees: readonly LinkedWorktree[], selector: string, cwd: string): LinkedWorktree[] {
    const path = realpathOrUndefined(resolve(cwd, selector));
    const byPath = worktrees.filter((worktree) => worktree.root === path);
    if (byPath.length > 0) return byPath;
    const byFolder = worktrees.filter((worktree) => basename(worktree.root) === selector);
    if (byFolder.length > 0) return byFolder;
    return worktrees.filter((worktree) => worktree.branch === selector);
}

function ambiguousMessage(
    selector: string,
    matches: readonly LinkedWorktree[],
    command: DevCommand,
    platform: NodeJS.Platform,
): string {
    const lines = [`"${selector}" names more than one worktree:`];
    for (const worktree of matches) lines.push(`  ${launchLine(worktree.root, command, platform)}`);
    return lines.join("\n");
}

function gitTopLevel(cwd: string): string {
    const result = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0) {
        const reason = result.stderr.toString().trim();
        throw new Error(reason || `${cwd} is not inside a Git checkout`);
    }
    return realpathSync(result.stdout.toString().trim());
}

function isLinkedWorktree(root: string): boolean {
    return statSync(join(root, ".git")).isFile();
}

function listLinkedWorktrees(cwd: string, mainRoot: string): LinkedWorktree[] {
    const result = Bun.spawnSync(["git", "worktree", "list", "--porcelain"], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0) {
        throw new Error(result.stderr.toString().trim() || "git worktree list failed");
    }
    const worktrees: LinkedWorktree[] = [];
    for (const entry of parsePorcelain(result.stdout.toString())) {
        const root = realpathOrUndefined(entry.path);
        if (root === undefined || root === mainRoot) continue;
        worktrees.push({ root, branch: entry.branch, modified: gitStateTime(root) });
    }
    return worktrees.sort((left, right) => right.modified - left.modified);
}

function parsePorcelain(text: string): PorcelainEntry[] {
    const entries: PorcelainEntry[] = [];
    for (const block of text.split("\n\n")) {
        const lines = block.split("\n");
        const pathLine = lines.find((line) => line.startsWith("worktree "));
        if (pathLine === undefined) continue;
        const branchLine = lines.find((line) => line.startsWith("branch "));
        entries.push({
            path: pathLine.slice("worktree ".length),
            branch: branchLine?.slice("branch ".length).replace(/^refs\/heads\//, ""),
        });
    }
    return entries;
}

function realpathOrUndefined(path: string): string | undefined {
    try {
        return realpathSync(path);
    } catch {
        return undefined;
    }
}

function gitStateTime(worktreeRoot: string): number {
    const gitDir = readGitDir(worktreeRoot);
    if (gitDir === undefined) return 0;
    for (const name of ["index", "HEAD"]) {
        const path = join(gitDir, name);
        if (existsSync(path)) return statSync(path).mtimeMs;
    }
    return 0;
}

function readGitDir(worktreeRoot: string): string | undefined {
    const pointer = join(worktreeRoot, ".git");
    if (!existsSync(pointer) || !statSync(pointer).isFile()) return undefined;
    const match = /^gitdir: (.+)$/m.exec(readFileSync(pointer, "utf8"));
    return match?.[1] === undefined ? undefined : resolve(worktreeRoot, match[1].trim());
}

interface UnselectedInput {
    readonly selector: string | undefined;
    readonly mainRoot: string;
    readonly command: DevCommand;
    readonly platform: NodeJS.Platform;
    readonly worktrees: readonly LinkedWorktree[];
}

function unselectedMessage(input: UnselectedInput): string {
    const lines: string[] = [];
    if (input.selector !== undefined) lines.push(`No worktree is named "${input.selector}".`);
    lines.push(`${input.mainRoot} is the main checkout. Start a trial from a worktree:`);
    if (input.worktrees.length === 0) {
        lines.push("  No linked worktrees. Create one with git worktree add.");
    } else {
        for (const worktree of input.worktrees.slice(0, MAX_LISTED_WORKTREES)) {
            lines.push(`  ${launchLine(worktree.root, input.command, input.platform)}`);
        }
        const hidden = input.worktrees.length - MAX_LISTED_WORKTREES;
        if (hidden > 0) lines.push(`  and ${hidden} more: git worktree list`);
    }
    lines.push(`Or name one: bun run ${input.command} <folder, branch or path>`);
    return lines.join("\n");
}

function launchLine(path: string, command: DevCommand, platform: NodeJS.Platform): string {
    if (platform === "win32") return `cd "${path}"; bun run ${command}`;
    return `cd ${shellQuote(path)} && bun run ${command}`;
}

function shellQuote(value: string): string {
    if (!SHELL_SPECIAL.test(value)) return value;
    return `'${value.replace(/'/g, "'\\''")}'`;
}

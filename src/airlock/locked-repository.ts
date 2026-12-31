// A repository whose Git config no Airlock VM can change while the host reads it.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { DIFF_REFUSALS, DiffUnavailable } from "./diff-refusal.ts";
import { type Mount, vmCanWrite, whyGitIsWritable, writableMounts } from "./vm-writable.ts";

export interface LockedRepository {
    readonly gitDir: string;
    readonly commonDir: string;
    readonly workTree: string;
}

/** The repository `cwd` is in. Throws DiffUnavailable when the VM could change what git reads there. */
export function lockedRepository(cwd: string, env: NodeJS.ProcessEnv): LockedRepository {
    let mounts: readonly Mount[];
    try {
        mounts = writableMounts();
    } catch {
        throw new DiffUnavailable(DIFF_REFUSALS.unreadableRecords);
    }
    try {
        return checkedRepository(cwd, env, mounts);
    } catch (error) {
        if (error instanceof DiffUnavailable) throw error;
        throw new DiffUnavailable(DIFF_REFUSALS.unchecked);
    }
}

function checkedRepository(cwd: string, env: NodeJS.ProcessEnv, mounts: readonly Mount[]): LockedRepository {
    const unwritable = (path: string): boolean => !vmCanWrite(path, mounts);
    const workTree = folderWithGit(realpathSync(cwd));
    if (workTree === undefined) throw new DiffUnavailable(DIFF_REFUSALS.unchecked);
    const dotGit = join(workTree, ".git");
    // Naming the folder stops git looking for a repository, so one made later is not read.
    const named = { ...env, GIT_DIR: dotGit, GIT_WORK_TREE: workTree };
    const folders = git(cwd, named, ["rev-parse", "--absolute-git-dir", "--git-common-dir"]);
    const [gitDir, common] = folders?.split("\n") ?? [];
    if (!gitDir || !common) throw new DiffUnavailable(DIFF_REFUSALS.unchecked);
    const repository = { gitDir, commonDir: resolve(cwd, common), workTree };
    // A git folder elsewhere that the VM can write stays writable after any restart.
    if ([repository.gitDir, repository.commonDir].some((folder) => folder !== dotGit && !unwritable(folder))) {
        throw new DiffUnavailable(DIFF_REFUSALS.writableConfig);
    }
    // A .git the VM can rewrite is believed only when the git dir it names claims it back.
    if (!unwritable(dotGit) && !isLinkedWorktree(repository, unwritable)) {
        throw new DiffUnavailable(gitRefusal(workTree, mounts));
    }
    const read = configPaths(cwd, { ...env, ...repositoryEnv(repository) });
    if (read === undefined) throw new DiffUnavailable(DIFF_REFUSALS.unchecked);
    // Git reads this one once it exists, so a link there counts before it has a target.
    const all = [...read, join(repository.gitDir, "config.worktree")];
    if (![...new Set(all)].every(unwritable)) throw new DiffUnavailable(DIFF_REFUSALS.writableConfig);
    return repository;
}

function gitRefusal(workTree: string, mounts: readonly Mount[]): string {
    const why = whyGitIsWritable(workTree, mounts);
    if (why === "link") return DIFF_REFUSALS.gitLink;
    if (why === "inside") return DIFF_REFUSALS.insideWritable;
    return why === "no-record" ? DIFF_REFUSALS.noRecord : DIFF_REFUSALS.notProtected;
}

export function repositoryEnv(repository: LockedRepository): Record<string, string> {
    return {
        GIT_DIR: repository.gitDir,
        GIT_COMMON_DIR: repository.commonDir,
        GIT_WORK_TREE: repository.workTree,
    };
}

// `git worktree add` puts the git dir in `worktrees/` and records the folder's .git file in it.
function isLinkedWorktree(repository: LockedRepository, unwritable: (path: string) => boolean): boolean {
    const { gitDir, commonDir, workTree } = repository;
    const backlink = join(gitDir, "gitdir");
    // Only a worktree's git dir has this file.
    if (!existsSync(backlink) || !unwritable(backlink) || !lstatSync(join(workTree, ".git")).isFile()) return false;
    if (!isSameFile(dirname(realpathSync(gitDir)), join(commonDir, "worktrees"))) return false;
    const claimed = resolve(gitDir, readFileSync(backlink, "utf8").trim());
    return basename(claimed) === ".git" && isSameFile(dirname(claimed), workTree);
}

function isSameFile(left: string, right: string): boolean {
    const first = statSync(left, { bigint: true });
    const second = statSync(right, { bigint: true });
    return first.dev === second.dev && first.ino === second.ino;
}

function folderWithGit(from: string): string | undefined {
    for (let folder = from; ; folder = dirname(folder)) {
        if (existsSync(join(folder, ".git"))) return folder;
        if (dirname(folder) === folder) return undefined;
    }
}

// Every config file git reads, and every file one includes, including those not there yet.
function configPaths(cwd: string, env: NodeJS.ProcessEnv): string[] | undefined {
    const listed = git(cwd, env, ["config", "--list", "--show-origin", "-z"]);
    if (listed === undefined) return undefined;
    const fields = listed.split("\0");
    const paths: string[] = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const origin = fields[index]!;
        const [key = "", value = ""] = fields[index + 1]!.split("\n", 2);
        const file = origin.startsWith("file:") ? resolve(cwd, origin.slice("file:".length)) : undefined;
        if (file !== undefined) paths.push(file);
        else if (origin !== "command line:") return undefined;
        if (key !== "include.path" && !/^includeif\.[\s\S]*\.path$/.test(key)) continue;
        const included = includedPath(value, file);
        if (included === undefined) return undefined;
        paths.push(included);
    }
    return paths;
}

// Not normalized: ".." after a link means something else than it looks like.
function includedPath(value: string, from: string | undefined): string | undefined {
    if (value.startsWith("~/")) return `${process.env.HOME ?? homedir()}/${value.slice(2)}`;
    if (value.startsWith("/")) return value;
    if (value.startsWith("~") || value.startsWith("%(") || from === undefined) return undefined;
    return `${dirname(from)}/${value}`;
}

function git(cwd: string, env: NodeJS.ProcessEnv, args: readonly string[]): string | undefined {
    const result = spawnSync("git", [...args], { cwd, env, encoding: "utf8", timeout: 2_000, windowsHide: true });
    return result.status === 0 ? result.stdout : undefined;
}

// Git that the host runs on its own in a workspace must not run what the workspace's config names.
import { spawnSync } from "node:child_process";

import { airlockOnInHome } from "./home-setting.ts";
import { lockedRepository, repositoryEnv } from "./locked-repository.ts";

export interface HostGit {
    readonly args: string[];
    readonly env: NodeJS.ProcessEnv;
}

// These read what is in the files, so they run only where the VM cannot change the git config.
const READS_CONTENT = new Set(["status", "diff", "grep"]);

// These read file content, so git would run the content filters on it.
const RUNS_FILTERS = new Set(["status", "diff", "ls-files"]);

export function hostGit(cwd: string, args: readonly string[]): HostGit {
    if (!airlockOnInHome()) return { args: [...args], env: process.env };
    const overrides: [key: string, value: string][] = [
        ["core.fsmonitor", "false"],
        ["core.hooksPath", "/dev/null"],
    ];
    const hardened = [...args];
    const command = commandIndex(args);
    const pinned = READS_CONTENT.has(args[command] ?? "") ? pinnedRepository(cwd, overrides) : {};
    if (RUNS_FILTERS.has(args[command] ?? "")) {
        overrides.push(...disabledFilters(cwd, { ...process.env, ...pinned }));
        const flags: string[] = [];
        // A dirty check of a submodule runs a second git under the submodule's own config.
        if (args[command] !== "ls-files") flags.push("--ignore-submodules=dirty");
        // Diff drivers, `diff.external` and textconv are all programs the config names.
        if (args[command] === "diff") {
            flags.push("--no-ext-diff", "--no-textconv");
            overrides.push(["diff.submodule", "short"]);
        }
        hardened.splice(command + 1, 0, ...flags);
    }
    const env = { ...withGitConfig(overrides), ...pinned };
    // A missing object in a partial clone is fetched by running what the remote names.
    env.GIT_NO_LAZY_FETCH = "1";
    // No transport at all, which also covers git too old to know the variable above.
    env.GIT_ALLOW_PROTOCOL = "";
    return { args: hardened, env };
}

// The variables that hold git to the checked repository.
function pinnedRepository(cwd: string, overrides: readonly (readonly [string, string])[]): Record<string, string> {
    const env = { ...withGitConfig(overrides), GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };
    return repositoryEnv(lockedRepository(cwd, env));
}

// The first argument that is not a global option or the value of `-c`.
function commandIndex(args: readonly string[]): number {
    let index = 0;
    while (args[index]?.startsWith("-")) index += args[index] === "-c" ? 2 : 1;
    return index;
}

// Every scope: the person's own filter, such as LFS, runs programs the repository's config names.
function disabledFilters(cwd: string, env: NodeJS.ProcessEnv): [string, string][] {
    const list = spawnSync("git", ["config", "--list", "--name-only", "-z"], {
        cwd,
        env,
        encoding: "utf8",
        timeout: 2_000,
        windowsHide: true,
    });
    // Fail closed: without the list a filter could still run.
    if (list.status !== 0) throw new Error("Airlock could not read this repository's git config");
    const drivers = new Set<string>();
    for (const key of list.stdout.split("\0")) {
        const driver = /^filter\.([\s\S]+)\.(?:clean|smudge|process|required)$/.exec(key)?.[1];
        if (driver !== undefined) drivers.add(driver);
    }
    return [...drivers].flatMap((driver): [string, string][] => [
        [`filter.${driver}.clean`, ""],
        [`filter.${driver}.smudge`, ""],
        [`filter.${driver}.process`, ""],
        [`filter.${driver}.required`, "false"],
    ]);
}

// Environment pairs, not `-c`: a filter name may contain "=".
function withGitConfig(overrides: readonly (readonly [string, string])[]): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    const start = Number(env.GIT_CONFIG_COUNT ?? 0) || 0;
    overrides.forEach(([key, value], offset) => {
        env[`GIT_CONFIG_KEY_${start + offset}`] = key;
        env[`GIT_CONFIG_VALUE_${start + offset}`] = value;
    });
    env.GIT_CONFIG_COUNT = String(start + overrides.length);
    env.GIT_OPTIONAL_LOCKS = "0";
    return env;
}

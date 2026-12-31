import { createFileReadCache, createReadCache } from "../store/read-cache.ts";

import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
    EMPTY_POOL_FILE,
    NO_PRESERVED_POOL_FIELDS,
    type LearnedFacts,
    type PoolFile,
    type PoolFileDefaults,
    type PoolFileIssue,
    type PoolFileModel,
    issueSeverity,
    parsePoolFileText,
} from "./pool-file.ts";
import { resolveHostLoad } from "../airlock/host-loads.ts";
import { veraProfileDirectory } from "../profile-paths.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";

export type PoolScope = "user" | "repo";

export interface ScopedPoolIssue extends PoolFileIssue {
    readonly scope: PoolScope;
    readonly path: string;
}

export interface LoadedPoolFile {
    readonly merged: PoolFile;
    readonly user: PoolFile;
    readonly repo: PoolFile;
    readonly issues: readonly ScopedPoolIssue[];
}

export interface LoadPoolFileOptions {
    readonly userPath?: string;
    readonly repoPath?: string;
    readonly repoRoot?: string;
}

export function poolFileIssueNotices(
    issues: readonly ScopedPoolIssue[],
): readonly string[] {
    return issues.map((issue) => {
        const where = issue.path === ""
            ? `${issue.scope} pool file`
            : `${issue.scope} pool file at ${issue.path}`;
        return issueSeverity(issue) === "warning"
            ? `Pool warning: ${where}: ${issue.message}`
            : `Pool error: ${where}: ${issue.message}`;
    });
}

/** A test run gets a scratch file per process instead of the developer's own pool. A test that resolves this path without meaning to would otherwise write entries into that pool. */
export function userPoolFilePath(): string {
    const override = process.env.VERA_POOL_FILE;
    if (override !== undefined && override.length > 0) {
        return override;
    }
    if (process.env.NODE_ENV === "test") {
        return join(tmpdir(), "vera-test-pool", `${process.pid}.json`);
    }
    return join(veraProfileDirectory(), "pool.json");
}

export function repoPoolFilePath(repoRoot: string): string {
    return join(repoRoot, ".vera", "pool.json");
}

const mergedPoolCache = createReadCache<LoadedPoolFile>();

export function loadPoolFile(
    options: LoadPoolFileOptions = {},
): LoadedPoolFile {
    const issues: ScopedPoolIssue[] = [];
    const userPath = options.userPath ?? userPoolFilePath();
    const user = readScope(
        userPath,
        "user",
        issues,
    );
    const repoPath = options.repoPath
        ?? (options.repoRoot === undefined
            ? undefined
            : repoPoolFilePath(options.repoRoot));
    const repo = repoPath === undefined
        ? EMPTY_POOL_FILE
        : readRepoScope(repoPath, options.repoRoot, issues);

    return mergedPoolCache(JSON.stringify([userPath, repoPath]), [user, repo, JSON.stringify(issues)],
        () => ({ merged: mergePoolFiles(user, repo), user, repo, issues }));
}

function readRepoScope(path: string, repoRoot: string | undefined, issues: ScopedPoolIssue[]): PoolFile {
    const allowed = repoRoot === undefined
        ? resolveHostLoad(path, dirname(path), false)
        : resolveHostLoad(path, repoRoot);
    if ("refusal" in allowed) {
        issues.push({ scope: "repo", path, message: allowed.refusal });
        return EMPTY_POOL_FILE;
    }
    return readScope(allowed.path, "repo", issues);
}

export function mergePoolFiles(under: PoolFile, over: PoolFile): PoolFile {
    const models: Record<string, PoolFileModel> = { ...under.models };
    for (const [id, entry] of Object.entries(over.models)) {
        const existing = under.models[id];
        models[id] = existing === undefined
            ? entry
            : mergeModel(existing, entry);
    }

    return {
        defaults: mergeDefaults(under.defaults, over.defaults),
        models,
    };
}

function mergeDefaults(
    under: PoolFileDefaults,
    over: PoolFileDefaults,
): PoolFileDefaults {
    return {
        ...under,
        ...over,
    };
}

function mergeModel(
    under: PoolFileModel,
    over: PoolFileModel,
): PoolFileModel {
    const efforts = mergeRecord(under.efforts, over.efforts);
    const learned = mergeRecord(
        under.learned,
        over.learned,
    ) as LearnedFacts | undefined;
    return {
        ...under,
        ...over,
        ...(efforts === undefined ? {} : { efforts }),
        ...(learned === undefined ? {} : { learned }),
    };
}

function mergeRecord<T>(
    under: Readonly<Record<string, T>> | undefined,
    over: Readonly<Record<string, T>> | undefined,
): Readonly<Record<string, T>> | undefined {
    if (under === undefined) {
        return over;
    }
    if (over === undefined) {
        return under;
    }
    return { ...under, ...over };
}

function readScope(
    path: string,
    scope: PoolScope,
    issues: ScopedPoolIssue[],
): PoolFile {
    const parsed = readParsedPool(path);
    for (const issue of parsed.issues) {
        issues.push({ ...issue, scope });
    }
    return parsed.file;
}

const readParsedPool = createFileReadCache((path): ReturnType<typeof parsePoolFileText> => {
    try {
        return parsePoolFileText(readRegularFileTextSync(path));
    } catch {
        return { file: EMPTY_POOL_FILE, issues: [], preserved: NO_PRESERVED_POOL_FIELDS };
    }
});

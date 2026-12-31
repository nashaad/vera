import { resolveHostLoad, type HostLoad } from "../airlock/host-loads.ts";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { veraProfileDirectory } from "../profile-paths.ts";
import { repoRulesDirectory } from "../repo-paths.ts";

export const RULES_DIR_NAME = "rules";

const MAX_RULE_BYTES = 128 * 1024;
const MAX_ALWAYS_ON_BYTES = 256 * 1024;

export type RuleScope = "user" | "project";

export interface Rule {
    readonly scope: RuleScope;
    readonly path: string;
    readonly displayPath: string;
    /** Empty means the rule is always on and loads at session start. */
    readonly paths: readonly string[];
    readonly body: string;
}

export interface RuleWarning {
    readonly scope: RuleScope;
    readonly message: string;
}

export interface RuleSnapshot {
    readonly rules: readonly Rule[];
    readonly warnings: readonly RuleWarning[];
}

/** Defaulted from the home; passed explicitly by callers that must not read the real home. */
export interface RuleDirectories {
    readonly user: string;
    // Absent when there is no repo folder.
    readonly repo?: string;
    /** Repo rules must resolve inside this folder while Airlock is on. */
    readonly workspace?: string;
    readonly airlockOn?: boolean;
}

export function userRulesDir(): string {
    return join(veraProfileDirectory(), RULES_DIR_NAME);
}

export function repoRulesDir(workspace: string): string {
    return repoRulesDirectory(workspace);
}

export function ruleDirectories(workspace?: string): RuleDirectories {
    return workspace === undefined
        ? { user: userRulesDir() }
        : { user: userRulesDir(), repo: repoRulesDir(workspace), workspace };
}

export async function loadRules(
    directories: RuleDirectories,
): Promise<RuleSnapshot> {
    const rules: Rule[] = [];
    const warnings: RuleWarning[] = [];
    for (const [scope, directory] of [
        ["user", directories.user],
        ["project", directories.repo],
    ] as const) {
        if (directory === undefined) continue;
        // The user's own rules may link anywhere but a secret file.
        const confined = scope === "project" && directories.workspace !== undefined;
        const resolveRule = (path: string): HostLoad => confined
            ? resolveHostLoad(path, directories.workspace!, directories.airlockOn)
            : resolveHostLoad(path, directory, false);
        rules.push(...await loadScope(scope, directory, warnings, resolveRule));
    }
    return { rules, warnings };
}

export function alwaysOnRules(
    rules: readonly Rule[],
    scope: RuleScope,
): readonly Rule[] {
    const chosen: Rule[] = [];
    let total = 0;
    for (const rule of rules) {
        if (rule.scope !== scope || rule.paths.length > 0) {
            continue;
        }
        total += Buffer.byteLength(rule.body, "utf8");
        if (total > MAX_ALWAYS_ON_BYTES) {
            break;
        }
        chosen.push(rule);
    }
    return chosen;
}

export function rulesForReadPaths(
    rules: readonly Rule[],
    workspace: string,
    readPaths: readonly string[],
    alreadyInjected: ReadonlySet<string>,
): readonly Rule[] {
    const relatives = readPaths
        .map((path) => workspaceRelativePath(workspace, path))
        .filter((path): path is string => path !== undefined);
    if (relatives.length === 0) {
        return [];
    }
    return rules.filter((rule) =>
        rule.paths.length > 0
        && !alreadyInjected.has(rule.path)
        && rule.paths.some((glob) =>
            relatives.some((relativePath) => globMatches(glob, relativePath))
        )
    );
}

export function formatRuleReminder(rules: readonly Rule[]): string {
    // Trailing newlines are stripped so two rules join as one blank line.
    return rules
        .map((rule) =>
            `Contents of ${rule.displayPath}:\n\n${rule.body.replace(/\n+$/, "")}`
        )
        .join("\n\n");
}

export function globMatches(glob: string, relativePath: string): boolean {
    const pattern = posixPath(glob);
    const value = posixPath(relativePath);
    if (pattern.length === 0 || value.length === 0) {
        return false;
    }
    return globRegExp(pattern).test(value);
}

export function workspaceRelativePath(
    workspace: string,
    path: string,
): string | undefined {
    const resolved = isAbsolute(path) ? path : join(workspace, path);
    const rel = relative(workspace, resolved);
    if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
        return undefined;
    }
    return posixPath(rel);
}

function scopeLabel(scope: RuleScope): string {
    return scope === "project" ? "repo" : scope;
}

async function loadScope(
    scope: RuleScope,
    dir: string,
    warnings: RuleWarning[],
    resolveRule: (path: string) => HostLoad,
): Promise<readonly Rule[]> {
    let names: string[];
    try {
        names = await readdir(dir);
    } catch (error) {
        if (!isMissingFile(error)) {
            warnings.push({
                scope,
                message: `${dir} could not be read, so no ${scopeLabel(scope)} rules were loaded`,
            });
        }
        return [];
    }
    const files = names
        .filter((name) => name.toLowerCase().endsWith(".md"))
        .sort((left, right) => left.localeCompare(right));
    const rules: Rule[] = [];
    for (const name of files) {
        const rule = await loadRule(scope, dir, name, warnings, resolveRule);
        if (rule !== undefined) {
            rules.push(rule);
        }
    }
    return rules;
}

async function loadRule(
    scope: RuleScope,
    dir: string,
    name: string,
    warnings: RuleWarning[],
    resolveRule: (path: string) => HostLoad,
): Promise<Rule | undefined> {
    const path = join(dir, name);
    const allowed = resolveRule(path);
    if ("refusal" in allowed) {
        warnings.push({ scope, message: `${displayPathFor(scope, name)} was skipped: ${allowed.refusal}` });
        return undefined;
    }
    let text: string;
    try {
        const details = await stat(allowed.path);
        if (!details.isFile()) {
            return undefined;
        }
        if (details.size > MAX_RULE_BYTES) {
            warnings.push({
                scope,
                message: `${displayPathFor(scope, name)} is larger than 128 KB, so it was skipped`,
            });
            return undefined;
        }
        const { isSecretFile } = await import("./secret-files.ts");
        if (isSecretFile(allowed.path)) {
            warnings.push({
                scope,
                message: `${displayPathFor(scope, name)} links to a file that holds secrets, so it was skipped`,
            });
            return undefined;
        }
        const bytes = await readFile(allowed.path);
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        warnings.push({
            scope,
            message: `${displayPathFor(scope, name)} could not be read, so it was skipped`,
        });
        return undefined;
    }
    const parsed = parseRule(text);
    if (parsed === undefined) {
        warnings.push({
            scope,
            message:
                `${displayPathFor(scope, name)} has frontmatter that is not a paths list, so it was skipped`,
        });
        return undefined;
    }
    return {
        scope,
        path,
        displayPath: displayPathFor(scope, basename(path)),
        paths: parsed.paths,
        body: parsed.body,
    };
}

function displayPathFor(scope: RuleScope, name: string): string {
    const root = scope === "user" ? "<home>" : ".vera";
    return `${root}/${RULES_DIR_NAME}/${name}`;
}

interface ParsedRule {
    readonly paths: readonly string[];
    readonly body: string;
}

function parseRule(text: string): ParsedRule | undefined {
    const stripped = text.startsWith("﻿") ? text.slice(1) : text;
    if (!stripped.startsWith("---")) {
        return { paths: [], body: stripped };
    }
    const end = stripped.indexOf("\n---", 3);
    if (end === -1) {
        return { paths: [], body: stripped };
    }
    const frontmatter = stripped.slice(stripped.indexOf("\n") + 1, end + 1);
    const afterFence = stripped.indexOf("\n", end + 1);
    const body = afterFence === -1 ? "" : stripped.slice(afterFence + 1);
    let parsed: unknown;
    try {
        parsed = Bun.YAML.parse(frontmatter);
    } catch {
        return undefined;
    }
    const paths = parsePaths(parsed);
    if (paths === undefined) {
        return undefined;
    }
    return { paths, body: body.replace(/^\n+/, "") };
}

/** Unknown frontmatter keys are ignored: a later trigger is a new key, not a new format. */
function parsePaths(value: unknown): readonly string[] | undefined {
    if (value === null || value === undefined) {
        return [];
    }
    if (typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const raw = (value as { readonly paths?: unknown }).paths;
    if (raw === undefined || raw === null) {
        return [];
    }
    if (typeof raw === "string") {
        const glob = raw.trim();
        return glob.length === 0 ? undefined : [glob];
    }
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const globs: string[] = [];
    for (const item of raw) {
        if (typeof item !== "string" || item.trim().length === 0) {
            return undefined;
        }
        globs.push(item.trim());
    }
    return globs;
}

function globRegExp(glob: string): RegExp {
    let pattern = "";
    for (let index = 0; index < glob.length;) {
        if (glob.startsWith("**/", index)) {
            pattern += "(?:.*/)?";
            index += 3;
            continue;
        }
        if (glob.startsWith("**", index) && index + 2 === glob.length) {
            pattern += ".*";
            index += 2;
            continue;
        }
        const char = glob[index]!;
        if (char === "*") {
            pattern += "[^/]*";
        } else if (char === "?") {
            pattern += "[^/]";
        } else {
            pattern += escapeRegExp(char);
        }
        index += 1;
    }
    return new RegExp(`^${pattern}$`);
}

function escapeRegExp(value: string): string {
    return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

function posixPath(path: string): string {
    return path.split(sep).join("/");
}

function isMissingFile(error: unknown): boolean {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
}

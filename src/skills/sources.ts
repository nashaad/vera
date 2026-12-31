import { resolveHostLoad } from "../airlock/host-loads.ts";
import { realpathSync } from "node:fs";
import { relative, resolve, isAbsolute } from "node:path";

import {
    defaultVeraConfigPath,
    parseSkillPatterns,
    VeraConfigError,
    veraConfigProblem,
    type VeraConfig,
} from "../config.ts";
import { collectConfigProblem, describeConfigProblem } from "../config/diagnostic.ts";
import { loadOptionalEffectiveVeraConfig as loadOptionalVeraConfig } from "../config/effective.ts";
import { includedExtensionConfigs } from "../extensions/included.ts";
import { mergeExtensionScopes } from "../extensions/discovery.ts";
import { withoutPluginExtensionPaths } from "../extensions/plugin-paths.ts";
import { loadExtensionManifest } from "../extensions/manifest.ts";
import { selectedVeraHome } from "../profile-paths.ts";
import { repoVeraConfigPath } from "../repo-paths.ts";
import { readPluginCatalog, type PluginCatalog, type PluginRoot } from "../plugins/catalog.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";

export interface ExtensionSkillRoot {
    readonly extensionId: string;
    readonly path: string;
}

export interface SkillSources {
    readonly disabledSkills: readonly string[];
    readonly extensionRoots: readonly ExtensionSkillRoot[];
    readonly pluginRoots: readonly PluginRoot[];
    readonly warnings: readonly string[];
    readonly pluginWarnings: readonly string[];
}

export function isSkillDisabled(
    name: string,
    patterns: readonly string[],
): boolean {
    return patterns.some((pattern) =>
        pattern.endsWith("*")
            ? name.startsWith(pattern.slice(0, -1))
            : name === pattern
    );
}

type Remembered<T> =
    | { readonly state: "loaded"; readonly value: T }
    | { readonly state: "kept"; readonly value: T; readonly problem: string }
    | { readonly state: "lost"; readonly problem: string };

// Per process and per path. An absent file loads as no settings, so only a file
// that has never loaded in this process turns every skill off.
const lastHomeConfigs = new Map<string, { readonly value: VeraConfig | undefined }>();
const lastRepoLists = new Map<string, { readonly value: readonly string[] }>();
const EVERY_SKILL: readonly string[] = ["*"];

// The host calls this at startup, so a file that breaks before the first
// session still has the settings the host started with.
export function rememberSkillSettings(repoRoot?: string): void {
    readHomeSettings();
    if (repoRoot !== undefined) {
        readRepoSkillSettings(repoRoot);
    }
}

// The home config skills use: the last one that loaded while the file is broken.
export function homeSkillConfig(): VeraConfig | undefined {
    const home = readHomeSettings();
    return home.state === "lost" ? undefined : home.value;
}

// Reads the home config and enabled extensions from disk, so every caller
// of the catalog sees the same set without threading it through the host.
export function resolveSkillSources(
    pluginCatalog: PluginCatalog = readPluginCatalog(),
): SkillSources {
    const warnings: string[] = [];
    const home = readHomeSettings();
    if (home.state !== "loaded") {
        warnings.push(skillSettingsNotice("config.json", home));
    }
    const config = home.state === "lost" ? undefined : home.value;
    let extensions;
    try {
        extensions = mergeExtensionScopes(
            includedExtensionConfigs(config ?? {}),
            withoutPluginExtensionPaths(config?.extensions ?? [], selectedVeraHome()),
        );
    } catch (error) {
        warnings.push(`extension skills could not be listed: ${errorMessage(error)}`);
        extensions = [];
    }
    const extensionRoots: ExtensionSkillRoot[] = [];
    for (const extension of extensions) {
        if (!extension.enabled) continue;
        try {
            const loaded = loadExtensionManifest(extension.path);
            for (const directory of loaded.manifest.contributes.skills) {
                const path = resolve(loaded.directory, directory);
                if (!isInside(loaded.directory, path)) {
                    warnings.push(
                        `${loaded.manifest.id}: skills directory ${directory} leaves the extension`,
                    );
                    continue;
                }
                extensionRoots.push({ extensionId: loaded.manifest.id, path });
            }
        } catch {
            // A broken manifest is reported by the extension registry.
        }
    }
    return {
        disabledSkills: home.state === "lost"
            ? EVERY_SKILL
            : config?.disabled_skills ?? [],
        extensionRoots,
        pluginRoots: pluginCatalog.skill_roots,
        warnings,
        pluginWarnings: pluginCatalog.warnings,
    };
}

export interface RepoSkillSettings {
    readonly disabledSkills: readonly string[];
    readonly warnings: readonly string[];
}

export function readRepoSkillSettings(
    repoRoot: string,
): RepoSkillSettings {
    const path = repoVeraConfigPath(repoRoot);
    const repo = remember(lastRepoLists, path, () => loadRepoList(path, repoRoot));
    if (repo.state === "loaded") {
        return { disabledSkills: repo.value, warnings: [] };
    }
    return {
        disabledSkills: repo.state === "kept" ? repo.value : EVERY_SKILL,
        warnings: [skillSettingsNotice(".vera/config.json", repo)],
    };
}

function readHomeSettings(): Remembered<VeraConfig | undefined> {
    return remember(
        lastHomeConfigs,
        defaultVeraConfigPath(),
        () => loadOptionalVeraConfig(),
    );
}

function loadRepoList(path: string, repoRoot: string): readonly string[] {
    const allowed = resolveHostLoad(path, repoRoot);
    if ("refusal" in allowed) {
        throw new VeraConfigError(path, allowed.refusal);
    }
    let source: string;
    try {
        source = readRegularFileTextSync(allowed.path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return [];
        }
        throw error;
    }
    let raw: unknown;
    try {
        raw = JSON.parse(source);
    } catch (error) {
        throw new VeraConfigError(path, `it is not valid JSON (${errorMessage(error)})`);
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new VeraConfigError(path, "it is not a JSON object");
    }
    const { value: patterns, problem } = collectConfigProblem(() =>
        parseSkillPatterns((raw as Record<string, unknown>).disabled_skills)
    );
    if (patterns === undefined) {
        throw new VeraConfigError(
            path,
            problem === undefined
                ? "disabled_skills is not a valid list"
                : describeConfigProblem(problem),
            problem?.field ?? "disabled_skills",
        );
    }
    return patterns;
}

function remember<T>(
    memory: Map<string, { readonly value: T }>,
    path: string,
    load: () => T,
): Remembered<T> {
    try {
        const value = load();
        memory.set(path, { value });
        return { state: "loaded", value };
    } catch (error) {
        const problem = error instanceof Error
            ? veraConfigProblem(error)
            : String(error);
        const kept = memory.get(path);
        return kept === undefined
            ? { state: "lost", problem }
            : { state: "kept", value: kept.value, problem };
    }
}

function skillSettingsNotice(
    file: string,
    read: Exclude<Remembered<unknown>, { readonly state: "loaded" }>,
): string {
    const reason = `${file} could not be read: ${read.problem.replace(/\.$/, "")}.`;
    return read.state === "kept"
        ? `${reason} Skills use the last settings that loaded.`
        : `${reason} Skills are off until it loads.`;
}

function isInside(root: string, path: string): boolean {
    let real: string;
    try {
        real = realpathSync(path);
    } catch {
        // A missing directory is skipped later by the catalog.
        real = path;
    }
    const offset = relative(root, real);
    return offset === "" || (!offset.startsWith("..") && !isAbsolute(offset));
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

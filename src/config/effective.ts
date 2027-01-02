import { guardUnusableConfig, noteAirlockUse } from "./airlock-guard.ts";
import { airlockUnreadableField } from "./airlock.ts";
import {
    checkVeraConfigValue,
    defaultVeraConfigPath,
    migrateShippedProviderDeclarations,
    loadOptionalVeraConfig,
    resolveVeraConfig,
    sandboxConfigOf,
    searchSkipFoldersInvalid,
    startingVeraConfig,
    VeraConfigError,
    VERA_CONFIG_SCHEMA_VERSION,
    type LoadVeraConfigOptions,
    type VeraConfig,
} from "../config.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";
import { defaultSearchSkipFolders, validSearchSkipFolders } from "../search-config.ts";
import type { PermissionMode, PermissionRule } from "../engine/permissions.ts";
import { invalidSandboxNeedsCommandBlock, restrictiveRule } from "./recovery-restrictions.ts";
import { LEGACY_TIER_IDS } from "./model-assignments.ts";
import { recoverIndexedArray } from "./recovery-arrays.ts";
import {
    configValueAt,
    formatConfigField,
    locateConfigField,
    removeConfigField,
    type ConfigFieldSegment,
} from "./fields.ts";

export type ConfigRecoveryReason =
    | "invalid_setting"
    | "removed_setting"
    | "missing_required"
    | "unsupported_schema"
    | "invalid_json"
    | "unreadable"
    | "cannot_isolate";

export interface ConfigRecoveryDiagnostic {
    readonly field: string;
    readonly reason: ConfigRecoveryReason;
    readonly detail?: string;
}

export interface EffectiveVeraConfig {
    readonly config: VeraConfig;
    readonly diagnostics: readonly ConfigRecoveryDiagnostic[];
    readonly setupRequired: boolean;
}

function setupConfig(): VeraConfig {
    return {
        ...startingVeraConfig(),
        model: "",
        approval_mode: "ask",
        permission_rules: [{ name: "config_unavailable", when: {}, then: "deny" }],
    };
}

export function unavailableVeraConfig(reason: "invalid_json" | "unreadable"): EffectiveVeraConfig {
    return { config: setupConfig(), diagnostics: [{ field: "config", reason }], setupRequired: true };
}

export function safeConfigField(segments: readonly ConfigFieldSegment[], reason = ""): string {
    const dynamicRoots = new Set(["permission_modes", "permission_profiles", "model_routes", "reviewer_profiles", "providers", "provider_endpoints"]);
    return formatConfigField(segments.map((segment, index) => {
        if (typeof segment !== "string") return segment;
        if (index === 1 && dynamicRoots.has(String(segments[0])) && !/^[a-z0-9][a-z0-9_-]*$/.test(segment)) return "<invalid>";
        // A mistyped Airlock key is named, since no tool runs until the person finds it.
        const namedKey = segments[0] === "airlock" && /^[A-Za-z_]{1,40}$/.test(segment);
        if (index === segments.length - 1 && reason === "unknown key" && !namedKey) return "<invalid>";
        return segment.replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 200);
    }));
}

export function safeConfigReason(reason: string): string {
    const prefix = reason.split(", found ", 1)[0] ?? "";
    if (/^(?:expected |[a-z_]+ (?:must be |is missing; it must be ))[a-zA-Z0-9 _.,/+:;()\-]+$/.test(prefix)) {
        return prefix;
    }
    if (prefix === "unknown key") return prefix;
    return "invalid setting";
}

function nearestField(root: unknown, field: string): readonly ConfigFieldSegment[] | undefined {
    let candidate = field;
    while (candidate.length > 0) {
        const found = locateConfigField(root, candidate);
        if (found !== undefined && found.length > 0) return found;
        const lastDot = candidate.lastIndexOf(".");
        const lastBracket = candidate.lastIndexOf("[");
        const end = Math.max(lastDot, lastBracket);
        if (end < 1) return undefined;
        candidate = candidate.slice(0, end);
    }
    return undefined;
}

function checkEffectiveConfig(path: string, value: unknown): VeraConfig {
    const migrated = migrateShippedProviderDeclarations(path, value, { persist: false });
    return checkVeraConfigValue(path, migrated);
}

function sourceField(root: Record<string, unknown>, field: string): string {
    if (root.permission_modes === undefined && root.permission_profiles !== undefined
        && (field === "permission_modes" || field.startsWith("permission_modes."))) {
        return `permission_profiles${field.slice("permission_modes".length)}`;
    }
    return field;
}

function canRemove(path: string, root: Record<string, unknown>, segments: readonly ConfigFieldSegment[]): boolean {
    if (typeof segments[segments.length - 1] === "number") return true;
    const copy = structuredClone(root);
    removeConfigField(copy, segments);
    try {
        checkEffectiveConfig(path, copy);
        return true;
    } catch (error) {
        return error instanceof VeraConfigError
            && (error.field === undefined || sourceField(root, error.field) !== formatConfigField(segments));
    }
}

function originalSegments(
    root: unknown,
    segments: readonly ConfigFieldSegment[],
    arrayIndexes: WeakMap<object, number[]>,
): readonly ConfigFieldSegment[] {
    const original: ConfigFieldSegment[] = [];
    let current = root;
    for (const segment of segments) {
        if (Array.isArray(current) && typeof segment === "number") {
            let indexes = arrayIndexes.get(current);
            if (indexes === undefined) {
                indexes = current.map((_, index) => index);
                arrayIndexes.set(current, indexes);
            }
            original.push(indexes[segment] ?? segment);
        } else {
            original.push(segment);
        }
        current = (current as Record<string, unknown>)[String(segment)];
    }
    return original;
}

function removeTracked(
    root: unknown,
    segments: readonly ConfigFieldSegment[],
    arrayIndexes: WeakMap<object, number[]>,
): void {
    const parent = configValueAt(root, segments.slice(0, -1));
    const last = segments[segments.length - 1];
    if (Array.isArray(parent) && typeof last === "number") {
        arrayIndexes.get(parent)?.splice(last, 1);
    }
    removeConfigField(root, segments);
}

export function loadEffectiveVeraConfig(options: LoadVeraConfigOptions = {}): EffectiveVeraConfig | undefined {
    const path = options.path ?? defaultVeraConfigPath();
    let source: string;
    try {
        source = readRegularFileTextSync(path);
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT"
            ? undefined
            : guarded(path, unavailableVeraConfig("unreadable"));
    }
    let value: unknown;
    try {
        value = JSON.parse(source);
    } catch {
        return guarded(path, unavailableVeraConfig("invalid_json"));
    }
    const effective = effectiveVeraConfigValue(path, value);
    const resolved = { ...effective, config: resolveVeraConfig(effective.config, options) };
    // These diagnostics mean nothing in the file was used.
    const wholeFile = effective.diagnostics.some((diagnostic) =>
        diagnostic.field === "config" || diagnostic.reason === "unsupported_schema");
    if (wholeFile) return guarded(path, resolved);
    noteAirlockUse(path, resolved.config);
    return resolved;
}

function guarded(path: string, effective: EffectiveVeraConfig): EffectiveVeraConfig {
    return { ...effective, config: guardUnusableConfig(path, effective.config) };
}

export function loadOptionalEffectiveVeraConfig(options: LoadVeraConfigOptions = {}): VeraConfig | undefined {
    const effective = loadEffectiveVeraConfig(options);
    if (effective?.setupRequired === true) return loadOptionalVeraConfig(options);
    return effective?.config;
}

export function loadOptionalSetupAwareVeraConfig(options: LoadVeraConfigOptions = {}): VeraConfig | undefined {
    return loadEffectiveVeraConfig(options)?.config;
}

function recoverSearch(config: VeraConfig, source: Record<string, unknown>): { config: VeraConfig; diagnostics: ConfigRecoveryDiagnostic[] } {
    if (!searchSkipFoldersInvalid(config)) return { config, diagnostics: [] };
    const search = source.search;
    if (typeof search !== "object" || search === null || Array.isArray(search)) {
        return { config, diagnostics: [{ field: "search", reason: "invalid_setting" }] };
    }
    const folders = (search as Record<string, unknown>).skip_folders;
    if (!Array.isArray(folders)) {
        return { config, diagnostics: [{ field: "search.skip_folders", reason: "invalid_setting" }] };
    }
    const valid: string[] = [];
    const diagnostics: ConfigRecoveryDiagnostic[] = [];
    for (const [index, folder] of folders.entries()) {
        if (validSearchSkipFolders([folder])) valid.push(folder as string);
        else diagnostics.push({ field: `search.skip_folders[${index}]`, reason: "invalid_setting" });
    }
    return {
        config: { ...config, search: { skip_folders: [...new Set([...defaultSearchSkipFolders(), ...valid])] } },
        diagnostics,
    };
}

const REMOVED_TIERS_DETAIL = "snappy, eco and extra were removed; this setting is ignored";

// One diagnostic per leftover tier key. The keys are skipped on load, so the file still parses.
function removedSettingDiagnostics(source: Record<string, unknown>): ConfigRecoveryDiagnostic[] {
    const assignments = source.model_assignments;
    if (typeof assignments !== "object" || assignments === null || Array.isArray(assignments)) return [];
    const record = assignments as Record<string, unknown>;
    const never = record.never_auto;
    const diagnostics: ConfigRecoveryDiagnostic[] = [];
    for (const tier of LEGACY_TIER_IDS) {
        if (Object.hasOwn(record, tier)) {
            diagnostics.push({ field: `model_assignments.${tier}`, reason: "removed_setting", detail: REMOVED_TIERS_DETAIL });
        }
        if (typeof never === "object" && never !== null && !Array.isArray(never) && Object.hasOwn(never, tier)) {
            diagnostics.push({ field: `model_assignments.never_auto.${tier}`, reason: "removed_setting", detail: REMOVED_TIERS_DETAIL });
        }
    }
    return diagnostics;
}

export function effectiveVeraConfigValue(path: string, value: unknown): EffectiveVeraConfig {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return { config: setupConfig(), diagnostics: [{ field: "config", reason: "invalid_setting" }], setupRequired: true };
    }
    const source = value as Record<string, unknown>;
    if (source.schema_version !== VERA_CONFIG_SCHEMA_VERSION) {
        return { config: setupConfig(), diagnostics: [{ field: "schema_version", reason: "unsupported_schema" }], setupRequired: true };
    }
    try {
        const recovered = recoverSearch(checkEffectiveConfig(path, source), source);
        return {
            config: recovered.config,
            diagnostics: [...removedSettingDiagnostics(source), ...recovered.diagnostics],
            setupRequired: false,
        };
    } catch (error) {
        if (!(error instanceof VeraConfigError)) throw error;
    }
    const root = structuredClone(source);
    const diagnostics: ConfigRecoveryDiagnostic[] = [];
    let setupRequired = false;
    const starting = startingVeraConfig();
    if (typeof root.model !== "string" || root.model.trim().length === 0) {
        diagnostics.push({ field: "model", reason: root.model === undefined ? "missing_required" : "invalid_setting" });
        root.model = starting.model;
        setupRequired = true;
    }

    const arrayIndexes = new WeakMap<object, number[]>();
    const restrictions: PermissionRule[] = [];
    let blockCommands = false;
    let unreadableAirlock: string | undefined;
    const modeRestrictions = new Map<string, { index: number; rule: PermissionRule }[]>();
    const recordInvalid = (segments: readonly ConfigFieldSegment[], value: unknown, reason: string): void => {
        const top = String(segments[0]);
        const field = safeConfigField(segments, reason);
        const name = `config_recovery.${field}`;
        diagnostics.push({ field, reason: "invalid_setting", detail: safeConfigReason(reason) });
        if (top === "permission_rules") {
            const rule = restrictiveRule(value, name);
            if (rule !== undefined) restrictions.push(rule);
        } else if ((top === "permission_modes" || top === "permission_profiles")
            && segments[2] === "rules" && typeof segments[3] === "number") {
            const rule = restrictiveRule(value, name);
            if (rule !== undefined) {
                const mode = String(segments[1]);
                const rules = modeRestrictions.get(mode) ?? [];
                rules.push({ index: segments[3], rule });
                modeRestrictions.set(mode, rules);
            }
        } else if (top === "airlock") {
            unreadableAirlock ??= airlockUnreadableField(field, reason);
        } else if (top === "approval_mode") {
            restrictions.push({ name, when: {}, then: "deny" });
        } else if (top === "sandbox" && invalidSandboxNeedsCommandBlock(root, formatConfigField(segments))) {
            blockCommands = true;
            restrictions.push(
                { name, when: { tool: "bash" }, then: "deny" },
                { name, when: { tool: "skill_script" }, then: "deny" },
            );
        }
    };
    while (true) {
        try {
            const config = checkEffectiveConfig(path, root);
            const permissionModes: Record<string, PermissionMode> = { ...config.permission_modes };
            for (const [name, recovered] of modeRestrictions) {
                const mode = permissionModes[name];
                if (mode === undefined) continue;
                const key = root.permission_modes === undefined ? "permission_profiles" : "permission_modes";
                const sourceRules = configValueAt(root, [key, name, "rules"]);
                const positions = Array.isArray(sourceRules) ? arrayIndexes.get(sourceRules) : undefined;
                const rules = mode.rules.map((rule, index) => ({ index: positions?.[index] ?? index, rule }));
                rules.push(...recovered);
                rules.sort((a, b) => a.index - b.index);
                permissionModes[name] = { ...mode, rules: rules.map((entry) => entry.rule) };
            }
            const withRestrictions: VeraConfig = {
                ...config,
                ...(unreadableAirlock === undefined ? {} : { airlock_unreadable: unreadableAirlock }),
                ...(blockCommands ? { sandbox: { ...sandboxConfigOf(config), recovery_block_commands: true } } : {}),
                ...(restrictions.length === 0 ? {} : { permission_rules: [...restrictions, ...config.permission_rules ?? []] }),
                ...(modeRestrictions.size === 0 ? {} : { permission_modes: permissionModes }),
            };
            const search = recoverSearch(withRestrictions, root);
            return {
                config: setupRequired ? {
                    ...search.config,
                    model: "",
                    approval_mode: "ask",
                    permission_rules: [
                        { name: "config_unavailable", when: {}, then: "deny" },
                        ...search.config.permission_rules ?? [],
                    ],
                } : search.config,
                diagnostics: [...diagnostics, ...removedSettingDiagnostics(root), ...search.diagnostics],
                setupRequired,
            };
        } catch (error) {
            if (!(error instanceof VeraConfigError) || error.field === undefined) {
                return {
                    config: setupConfig(),
                    diagnostics: [...diagnostics, { field: "config", reason: "cannot_isolate" }],
                    setupRequired: true,
                };
            }
            const field = sourceField(root, error.field);
            const located = nearestField(root, field);
            if (located === undefined) {
                return {
                    config: setupConfig(),
                    diagnostics: [...diagnostics, { field: "config", reason: "cannot_isolate" }],
                    setupRequired: true,
                };
            }
            const top = String(located[0]);
            if (top === "model" || top === "provider" || top === "schema_version") {
                diagnostics.push({ field: top, reason: "invalid_setting", detail: safeConfigReason(error.reason) });
                root[top] = top === "schema_version" ? VERA_CONFIG_SCHEMA_VERSION : starting[top];
                if (top !== "provider") setupRequired = true;
                continue;
            }
            if ((top === "permission_modes" || top === "permission_profiles") && located.length >= 2) {
                const modePath = located.slice(0, 2);
                const mode = configValueAt(root, modePath);
                if (typeof mode === "object" && mode !== null && !Array.isArray(mode)) {
                    const definition = mode as Record<string, unknown>;
                    if (field === formatConfigField([...modePath, "default"]) && definition.default !== "deny") {
                        definition.default = "deny";
                        diagnostics.push({ field: safeConfigField([...modePath, "default"]), reason: "invalid_setting", detail: safeConfigReason(error.reason) });
                        continue;
                    }
                    if (field === formatConfigField([...modePath, "rules"]) && !Array.isArray(definition.rules)) {
                        definition.rules = [];
                        const name = String(located[1]);
                        const rules = modeRestrictions.get(name) ?? [];
                        rules.push({ index: -1, rule: { name: `config_recovery.${safeConfigField(modePath)}`, when: {}, then: "deny" } });
                        modeRestrictions.set(name, rules);
                        diagnostics.push({ field: safeConfigField([...modePath, "rules"]), reason: "invalid_setting", detail: safeConfigReason(error.reason) });
                        continue;
                    }
                    const hasReviewRule = Array.isArray(definition.rules) && definition.rules.some((rule) =>
                        typeof rule === "object" && rule !== null && !Array.isArray(rule) && rule.then === "review"
                    );
                    if (field === formatConfigField([...modePath, "reviewer_profile"])
                        && ("reviewer_profile" in definition || definition.default === "review" || hasReviewRule)) {
                        delete definition.reviewer_profile;
                        if (definition.default === "review") definition.default = "deny";
                        if (Array.isArray(definition.rules)) {
                            for (const rule of definition.rules) {
                                if (typeof rule === "object" && rule !== null && !Array.isArray(rule) && rule.then === "review") rule.then = "deny";
                            }
                        }
                        diagnostics.push({ field: safeConfigField([...modePath, "reviewer_profile"]), reason: "invalid_setting", detail: safeConfigReason(error.reason) });
                        continue;
                    }
                }
            }
            if (recoverIndexedArray(path, root, located, arrayIndexes, checkEffectiveConfig, ({ segments, value, reason }) => recordInvalid(segments, value, reason))) continue;
            let segments = located;
            if (top === "permission_rules" && typeof located[1] === "number") {
                segments = located.slice(0, 2);
            } else if ((top === "permission_modes" || top === "permission_profiles")
                && located[2] === "rules" && typeof located[3] === "number") {
                segments = located.slice(0, 4);
            } else {
                while (segments.length > 1 && !canRemove(path, root, segments)) {
                    segments = segments.slice(0, -1);
                }
            }
            const original = originalSegments(root, segments, arrayIndexes);
            recordInvalid(original, configValueAt(root, segments), error.reason);
            removeTracked(root, segments, arrayIndexes);
        }
    }
}

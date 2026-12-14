import { VeraConfigError, VERA_CONFIG_SCHEMA_VERSION } from "../config.ts";
import { collectConfigProblem } from "./diagnostic.ts";
import { configValueAt, type ConfigFieldSegment } from "./fields.ts";
import { parsePermissionModeRule } from "./permission-modes.ts";

interface InvalidArrayEntry {
    readonly segments: readonly ConfigFieldSegment[];
    readonly value: unknown;
    readonly reason: string;
}

const STRING_LISTS = new Set([
    "disabled_included_extensions",
    "disabled_providers",
    "disabled_prompt_contributions",
    "disabled_skills",
    "enabled_tools",
]);

export function recoverIndexedArray(
    path: string,
    root: Record<string, unknown>,
    located: readonly ConfigFieldSegment[],
    indexes: WeakMap<object, number[]>,
    check: (path: string, value: unknown) => unknown,
    onInvalid: (entry: InvalidArrayEntry) => void,
): boolean {
    const indexAt = located.findIndex((segment) => typeof segment === "number");
    if (indexAt < 1) return false;
    const arrayPath = located.slice(0, indexAt);
    const array = configValueAt(root, arrayPath);
    if (!Array.isArray(array)) return false;
    const top = String(arrayPath[0]);
    const list = arrayPath.length === 1 && (STRING_LISTS.has(top)
        || top === "extensions" || top === "hooks" || top === "permission_rules"
        || top === "context_size_events");
    const inbox = arrayPath.length === 2 && top === "inbox" && arrayPath[1] === "admit";
    const domains = arrayPath.length === 2 && top === "sandbox" && arrayPath[1] === "allowed_domains";
    const mode = arrayPath.length === 3 && (top === "permission_modes" || top === "permission_profiles")
        && typeof arrayPath[1] === "string" && arrayPath[2] === "rules";
    if (!list && !inbox && !domains && !mode) return false;

    const previousIndexes = indexes.get(array) ?? array.map((_, index) => index);
    const kept: unknown[] = [];
    const keptIndexes: number[] = [];
    const seen = new Set<string>();
    let removed = false;
    for (const [index, value] of array.entries()) {
        let reason: string | undefined;
        if (mode) {
            const result = collectConfigProblem(() => parsePermissionModeRule(String(arrayPath[1]), index, value));
            if (result.value === undefined) reason = result.problem?.reason ?? "invalid setting";
        } else {
            const candidate: Record<string, unknown> = { schema_version: VERA_CONFIG_SCHEMA_VERSION, model: "recovery" };
            if (inbox) candidate.inbox = { admit: [value] };
            else if (domains) candidate.sandbox = { allowed_domains: [value] };
            else candidate[top] = [value];
            try {
                check(path, candidate);
            } catch (error) {
                if (!(error instanceof VeraConfigError)) throw error;
                reason = error.reason;
            }
            if (reason === undefined && (STRING_LISTS.has(top) || inbox)) {
                const normalized = (value as string).trim();
                if (seen.has(normalized)) reason = "expected each name once";
                else seen.add(normalized);
            }
        }
        if (reason === undefined) {
            kept.push(value);
            keptIndexes.push(previousIndexes[index] ?? index);
        } else {
            removed = true;
            onInvalid({ segments: [...arrayPath, previousIndexes[index] ?? index], value, reason });
        }
    }
    if (!removed) return false;
    array.length = 0;
    for (const value of kept) array.push(value);
    indexes.set(array, keptIndexes);
    return true;
}

import { parsePermissionRules } from "./permission-rules.ts";
import type { PermissionPredicate, PermissionRule } from "../engine/permissions.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function restrictiveRule(value: unknown, name: string): PermissionRule | undefined {
    if (isRecord(value) && value.then === "allow") return undefined;
    const rawPredicate = isRecord(value) && isRecord(value.when) ? value.when : {};
    let accepted: Record<string, unknown> = {};
    let predicate: PermissionPredicate = {};
    for (const [key, entry] of Object.entries(rawPredicate)) {
        const candidate = { ...accepted, [key]: entry };
        const parsed = parsePermissionRules([{ when: candidate, then: "deny" }]);
        if (parsed === undefined || parsed[0] === undefined) continue;
        accepted = candidate;
        predicate = parsed[0].when;
    }
    return { name, when: predicate, then: "deny" };
}

export function invalidSandboxNeedsCommandBlock(root: Record<string, unknown>, field: string): boolean {
    const sandbox = root.sandbox;
    if (!isRecord(sandbox)) return true;
    if (sandbox.enabled === false) return false;
    if (field === "sandbox.allowed_domains" || field.startsWith("sandbox.allowed_domains[")) return false;
    return true;
}

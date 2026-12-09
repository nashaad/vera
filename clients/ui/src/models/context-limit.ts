// The global context limit as Settings shows it, read from the `contextLimit` row of a host
// `model_settings` answer.

import { CONTEXT_LIMIT_CHOICES, formatContextLimit } from "../../../../src/engine/context-limit-options.ts";
import { overrideStatus } from "../../../../src/engine/override-status.ts";

export interface ContextLimitState {
    // The configured limit; absent while Auto is in effect.
    readonly tokens?: number;
    readonly source: "set" | "default";
    readonly reads: "live" | "inert";
    // Why the engine does not read it, when reads is "inert".
    readonly inert?: string;
}

export interface ContextLimitOption {
    // The select value: "auto" or a token count.
    readonly value: string;
    readonly label: string;
    readonly description: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function parseContextLimit(settings: unknown): ContextLimitState | undefined {
    const rows = record(record(settings)?.overrides)?.rows;
    if (!Array.isArray(rows)) return undefined;
    for (const entry of rows) {
        const row = record(entry);
        if (row?.key !== "contextLimit") continue;
        const source = row.source === "configured" ? "configured" : "default";
        const inert = typeof row.inert === "string" ? row.inert : undefined;
        const status = overrideStatus({ source, ...(inert === undefined ? {} : { inert }) });
        const value = row.value;
        const tokens = source === "configured" && typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
        return { ...(tokens === undefined ? {} : { tokens }), ...status, ...(inert === undefined ? {} : { inert }) };
    }
    return undefined;
}

export function contextLimitValue(tokens: number | undefined): string {
    return tokens === undefined ? "auto" : String(tokens);
}

// The presets, plus the configured value when it is not one of them.
export function contextLimitOptions(tokens: number | undefined): readonly ContextLimitOption[] {
    const options = CONTEXT_LIMIT_CHOICES.map((choice): ContextLimitOption => ({
        value: contextLimitValue(choice.tokens ?? undefined),
        label: choice.label,
        description: choice.description,
    }));
    if (tokens === undefined || options.some((option) => option.value === String(tokens))) return options;
    return [...options, { value: String(tokens), label: formatContextLimit(tokens), description: "set in config.json" }];
}

export function contextLimitFromValue(value: string): number | null | undefined {
    if (value === "auto") return null;
    const tokens = Number(value);
    return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}

export function contextLimitNow(state: ContextLimitState, scope: "coordinator" | "global" = "global"): string {
    if (state.tokens !== undefined) return formatContextLimit(state.tokens);
    return scope === "coordinator" ? "Auto, the project default" : "Auto, each model's maximum";
}

export function contextLimitStatus(state: ContextLimitState): string {
    const source = state.source === "set" ? "Set by you" : "Shipped default";
    const reads = state.reads === "live" ? "Read live" : `Not read: ${state.inert ?? "inert"}`;
    return `${source}. ${reads}.`;
}

import { groupContext, type ContextCategorySummary } from "../../../../src/core-extensions/context/context-data.ts";
import type { ContextComponent, ContextState } from "../session/model.ts";

export interface ContextCategory {
    readonly label: ContextCategorySummary["label"];
    readonly tokens: number;
    readonly items: readonly ContextComponent[];
}

export interface ContextBreakdown {
    readonly categories: readonly ContextCategory[];
    readonly partial: boolean;
    readonly remainder: number;
    readonly reserve: number | undefined;
    readonly free: number | undefined;
    readonly trigger: number | undefined;
}

export function contextBreakdown(context: ContextState, summary?: readonly ContextCategorySummary[]): ContextBreakdown {
    const categories = summary === undefined
        ? groupContext(context.components, true).map(({ label, tokens, components }) => ({ label, tokens, items: components }))
        : summary.map(({ label, tokens }) => ({ label, tokens, items: [] }));
    const counted = categories.reduce((sum, item) => sum + item.tokens, 0);
    const capacity = context.capacity;
    const trigger = contextTrigger(context);
    const available = capacity === undefined ? undefined : Math.max(0, capacity - context.tokens);
    const reserve = capacity === undefined || trigger === undefined || available === undefined ? undefined : Math.min(available, Math.max(0, capacity - trigger));
    return {
        categories,
        partial: summary === undefined,
        remainder: Math.max(0, context.tokens - counted),
        reserve,
        free: available === undefined ? undefined : available - (reserve ?? 0),
        trigger,
    };
}

export type ContextTone = "instructions" | "skills" | "system-tools" | "messages" | "system-prompt" | "extension-tools" | "custom-agents" | "other" | "reserve" | "free";

const CATEGORY_TONES: Record<ContextCategorySummary["label"], ContextTone> = {
    "Instructions": "instructions",
    "Skills": "skills",
    "System tools": "system-tools",
    "Messages": "messages",
    "System prompt": "system-prompt",
    "Extension tools": "extension-tools",
    "Custom agents": "custom-agents",
};

export interface ContextRow {
    readonly label: string;
    readonly tokens: number;
    readonly tone: ContextTone;
    readonly category?: ContextCategory;
}

export function contextRows(breakdown: ContextBreakdown): readonly ContextRow[] {
    const rows: ContextRow[] = breakdown.categories.map((category) => ({
        label: category.label, tokens: category.tokens, tone: CATEGORY_TONES[category.label], category,
    }));
    if (breakdown.remainder > 0) rows.push({ label: "Other", tokens: breakdown.remainder, tone: "other" });
    if (breakdown.free !== undefined) rows.push({ label: "Free space", tokens: breakdown.free, tone: "free" });
    if (breakdown.reserve !== undefined) rows.push({ label: "Compaction reserve", tokens: breakdown.reserve, tone: "reserve" });
    return rows;
}

export function contextTrigger(context: ContextState): number | undefined {
    const thresholds = [
        ...(context.triggerTokens === undefined ? [] : [context.triggerTokens]),
        ...(context.capacity === undefined || context.triggerFraction === undefined ? [] : [context.capacity * context.triggerFraction]),
    ];
    if (thresholds.length === 0) return undefined;
    return Math.min(...thresholds, context.capacity ?? Infinity);
}

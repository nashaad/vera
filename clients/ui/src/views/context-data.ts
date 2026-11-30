import { groupContext, type ContextCategorySummary } from "../../../../src/core-extensions/context/context-data.ts";
import type { ContextComponent, ContextState } from "../session/model.ts";

export interface ContextCategory {
    readonly label: string;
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

export function contextTrigger(context: ContextState): number | undefined {
    const thresholds = [
        ...(context.triggerTokens === undefined ? [] : [context.triggerTokens]),
        ...(context.capacity === undefined ? [] : [context.capacity * (context.triggerFraction ?? 0.82), context.capacity]),
    ];
    return thresholds.length === 0 ? undefined : Math.min(...thresholds);
}

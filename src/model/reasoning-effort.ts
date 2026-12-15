import type { EffectiveCatalogOptions } from "./catalog.ts";
import { coarsenOneStep } from "./effort-ladder.ts";
import { mergedEffortLevels } from "./effort-levels.ts";
import type {
    EffortSubstitutedEvent,
    ModelReasoningEffort,
} from "./types.ts";

export type ProviderReasoningEffort = string;

export interface ReasoningSelection {
    readonly requested: ModelReasoningEffort;
    readonly providerEffort?: ProviderReasoningEffort;
    readonly level?: string;
    readonly inferred: boolean;
}

export interface ResolveReasoningOptions extends EffectiveCatalogOptions {
    readonly supportedEfforts?: readonly string[];
    readonly defaultLevel?: string;
    readonly providerEfforts?: Readonly<Record<string, string>>;
}

/**
 * A prompt carries an effort only when a level list stands behind it. The list
 * is the caller's when it has one, otherwise it comes from the shared read the
 * picker makes: the provider listing, then stored models.dev details, then
 * nothing. Resolving a level never reaches the network.
 */
export async function resolveReasoningSelection(
    provider: string,
    model: string,
    requested: ModelReasoningEffort,
    options: ResolveReasoningOptions = {},
): Promise<ReasoningSelection> {
    const levels = options.supportedEfforts === undefined
        ? mergedEffortLevels(provider, model, options)
        : {
            supportedEfforts: options.supportedEfforts,
            ...(options.defaultLevel === undefined
                ? {}
                : { defaultLevel: options.defaultLevel }),
            ...(options.providerEfforts === undefined
                ? {}
                : { providerEfforts: options.providerEfforts }),
        };
    if (levels === undefined) {
        return { requested, inferred: false };
    }

    const supportedEfforts = levels.supportedEfforts;
    const efforts = levels.providerEfforts;
    if (efforts !== undefined && !supportedEfforts.includes(requested)) {
        const next = coarsenOneStep(requested, efforts);
        if (next !== undefined) {
            return {
                requested,
                providerEffort: next.providerEffort,
                ...(next.level === next.providerEffort
                    ? {}
                    : { level: next.level }),
                inferred: true,
            };
        }
    }

    const selection = inferReasoningSelection(
        requested,
        supportedEfforts,
        levels.defaultLevel,
    );
    return onWire(selection, levels.providerEfforts);
}

function onWire(
    selection: ReasoningSelection,
    providerEfforts: Readonly<Record<string, string>> | undefined,
): ReasoningSelection {
    const wire = selection.providerEffort === undefined
        ? undefined
        : providerEfforts?.[selection.providerEffort];
    return wire === undefined || wire === selection.providerEffort
        ? selection
        : {
            ...selection,
            providerEffort: wire,
            level: selection.providerEffort as string,
        };
}

export function inferReasoningSelection(
    requested: ModelReasoningEffort,
    supportedDescending: readonly string[],
    defaultLevel?: string,
): ReasoningSelection {
    const supported = uniqueNonEmptyStrings(supportedDescending);

    if (supported.includes(requested)) {
        return { requested, providerEffort: requested, inferred: true };
    }

    if (defaultLevel !== undefined && supported.includes(defaultLevel)) {
        return { requested, providerEffort: defaultLevel, inferred: true };
    }

    const usable = supported.filter((effort) => effort !== "none");
    if (usable.length === 0) {
        return { requested, inferred: true };
    }

    const moderate = usable.includes("medium")
        ? "medium"
        : usable[Math.floor(usable.length / 2)] as string;
    return { requested, providerEffort: moderate, inferred: true };
}

export function effortSubstitutionNotice(
    selection: ReasoningSelection,
): EffortSubstitutedEvent | undefined {
    const using = selection.level ?? selection.providerEffort;
    if (!selection.inferred || using === selection.requested) {
        return undefined;
    }
    return {
        type: "effort_substituted",
        requested: selection.requested,
        ...(using === undefined ? {} : { using }),
        reason: `the model does not offer effort "${selection.requested}"`,
    };
}

function uniqueNonEmptyStrings(values: readonly unknown[]): string[] {
    return [...new Set(values.filter((value): value is string => (
        typeof value === "string" && value.length > 0
    )))];
}

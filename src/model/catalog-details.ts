import { EFFORT_LADDER } from "./effort-ladder.ts";
import type { CatalogModel, ReasoningLevel } from "./catalog-shape.ts";
import type { ModelDetails, ModelReasoningOption } from "./model-details.ts";
import { modelNameFromId } from "./model-names.ts";
import { providerDefinition } from "../providers/definitions.ts";

export const LEVEL_LABELS: Readonly<Record<string, string>> = {
    off: "Off",
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra High",
    max: "Max",
};

/**
 * A toggle adds Off to the listed efforts only where the provider's request
 * format can switch thinking off. A toggle alone offers no choice.
 */
export function storedReasoningLevels(
    provider: string,
    options: readonly ModelReasoningOption[] | undefined,
): readonly ReasoningLevel[] {
    const values = new Set<string>();
    for (const option of options ?? []) {
        if (option.type !== "effort") continue;
        for (const value of option.values) values.add(value);
    }
    if (values.has("none")) {
        values.delete("none");
        values.add("off");
    }
    const toggleOff = values.size > 0 && !values.has("off")
        && options?.some((option) => option.type === "toggle") === true
        && providerDefinition(provider)?.compatibility.request?.includes("thinking-object") === true;
    if (toggleOff) values.add("off");
    const known = EFFORT_LADDER.filter((level) => values.has(level));
    const unknown = [...values].filter((level) => !(EFFORT_LADDER as readonly string[]).includes(level));
    return [...known, ...unknown].map((id) => ({
        id,
        label: LEVEL_LABELS[id] ?? titleCase(id),
        ...(id === "off" && !toggleOff ? { wire: "none" } : {}),
    }));
}

export function titleCase(id: string): string {
    return id
        .split(/[_-]+/)
        .filter((word) => word.length > 0)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
}

export function mergeModelDetails(
    provider: string,
    model: CatalogModel,
    details: ModelDetails | undefined,
): CatalogModel {
    if (details === undefined) return model;
    const generated = modelNameFromId(model.id);
    const providerNamed = model.label !== generated && model.label !== model.id;
    const providerLevels = model.levels.length > 0 || model.levels_known === true;
    return {
        ...model,
        label: !providerNamed && details.name !== undefined ? details.name : model.label,
        context_window: model.context_window ?? details.limits?.context,
        ...(providerLevels
            ? {}
            : {
                levels_known: true,
                levels: storedReasoningLevels(provider, details.reasoning_options),
            }),
    };
}

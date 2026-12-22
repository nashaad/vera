import { configuredModelFallback, type VeraConfig } from "./config.ts";
import type { LoopPolicy } from "./engine/loop-services.ts";
import type { ToolLoadingEntries } from "./tools/tool-loading.ts";
import type { ToolLoadingValue } from "./config/tool-loading.ts";

/**
 * The turn-shaping settings a config decides on its own, with no session to
 * consult. The resident host and an SDK run both read them from here, so a
 * new one reaches both without being wired twice.
 */
export type ConfiguredTurnPolicy = Pick<
    LoopPolicy,
    | "modelFallback"
    | "reviewerFallbackEffort"
    | "permissionModes"
    | "permissionRules"
    | "disabledPromptContributions"
    | "toolLoading"
    | "promptContributionOrder"
>;

export function configuredTurnPolicy(
    config: VeraConfig,
): ConfiguredTurnPolicy {
    const modelFallback = configuredModelFallback(config);
    const toolLoading = configuredToolLoading(config);
    return {
        reviewerFallbackEffort: "low",
        ...(modelFallback === undefined ? {} : { modelFallback }),
        ...(config.permission_modes === undefined
            ? {}
            : { permissionModes: config.permission_modes }),
        ...(config.permission_rules === undefined
            ? {}
            : { permissionRules: config.permission_rules }),
        ...(config.disabled_prompt_contributions === undefined ? {} : {
            disabledPromptContributions: config.disabled_prompt_contributions,
        }),
        ...(toolLoading === undefined ? {} : { toolLoading }),
        ...(config.prompt_contribution_order === undefined ? {} : {
            promptContributionOrder: config.prompt_contribution_order,
        }),
    };
}

/**
 * `enabled_tools` reads as an "always" entry for each name that `tool_loading`
 * does not already set. Undefined when neither setting is present.
 */
export function configuredToolLoading(config: VeraConfig): ToolLoadingEntries | undefined {
    if (config.enabled_tools === undefined && config.tool_loading === undefined) return undefined;
    // fromEntries, not assignment, so a name like "__proto__" stays an ordinary entry. Later entries win.
    const tools = Object.fromEntries<ToolLoadingValue>([
        ...(config.enabled_tools ?? []).map((name) => [name, "always"] as const),
        ...Object.entries(config.tool_loading?.tools ?? {}),
    ]);
    return { groups: { ...(config.tool_loading?.groups ?? {}) }, tools };
}

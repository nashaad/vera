/**
 * Every value the `tool_loading` setting accepts. `on_demand` joins this list
 * when on-demand loading lands; until then a save naming it is refused.
 */
export const TOOL_LOADING_VALUES = ["always", "off"] as const;

export type ToolLoadingValue = typeof TOOL_LOADING_VALUES[number];

export function isToolLoadingValue(value: unknown): value is ToolLoadingValue {
    return (TOOL_LOADING_VALUES as readonly unknown[]).includes(value);
}

import type { ToolLoadingValue } from "../../../../../../src/config/tool-loading.ts";
import type { ToolLoadingPatch, ToolSettings, ToolSettingsGroup, ToolSettingsTool, UnknownToolSetting } from "../../../../../../src/host/tool-settings.ts";
import type { ToolOffReason } from "../../../../../../src/tools/availability.ts";
import { reasonLabel } from "../../../views/context-tools.ts";
import { tokenCount } from "../../../session/notices.ts";

/** Tools shown per page inside one open group. */
export const TOOL_PAGE_SIZE = 100;

/** What a group menu can show. "mixed" is shown only, never picked. */
export type MenuValue = ToolLoadingValue | "mixed";

/** What a tool menu can pick: its own value, or "group" to drop its entry. */
export type ToolMenuPick = ToolLoadingValue | "group";

export interface ToolTotals {
    readonly tools: number;
    readonly groups: number;
    readonly tokens: number;
}

export interface GroupFilter {
    readonly visible: boolean;
    /** True when the query matched tool names, so the group opens to show them. */
    readonly toolsMatch: boolean;
    readonly tools: readonly ToolSettingsTool[];
}

const VALUE_LABELS: Record<ToolLoadingValue | "mixed" | "group", string> = {
    always: "Always",
    on_demand: "On demand",
    off: "Off",
    mixed: "Mixed",
    group: "Same as group",
};

// Only these reasons may name themselves in a group's note; the rest show next to each tool.
const NOTE_PHRASES: Partial<Record<ToolOffReason, string>> = {
    denied_by_rule: "blocked by a permission rule",
    turned_off: "turned off in settings",
    ships_off: "off by default",
};

export function valueLabel(value: MenuValue | ToolMenuPick): string {
    return VALUE_LABELS[value];
}

export function isSent(tool: ToolSettingsTool): boolean {
    return tool.state === "always";
}

export function isBlocked(tool: ToolSettingsTool): boolean {
    return tool.reason === "denied_by_rule";
}

/** Whether the group's menu can switch the tool. A tool off for any other reason, such as belonging to another agent, stays off. */
export function isChangeable(tool: ToolSettingsTool): boolean {
    return tool.state !== "off" || tool.reason === "turned_off" || tool.reason === "ships_off";
}

export function sentTools(group: ToolSettingsGroup): readonly ToolSettingsTool[] {
    return group.tools.filter(isSent);
}

export function sentTokens(group: ToolSettingsGroup): number {
    return sentTools(group).reduce((total, tool) => total + tool.estimatedTokens, 0);
}

/** The summary's totals: tools sent, groups with at least one, and their tokens. */
export function sentTotals(groups: readonly ToolSettingsGroup[]): ToolTotals {
    let tools = 0;
    let withSent = 0;
    let tokens = 0;
    for (const group of groups) {
        const sent = sentTools(group);
        if (sent.length === 0) continue;
        withSent++;
        tools += sent.length;
        tokens += sentTokens(group);
    }
    return { tools, groups: withSent, tokens };
}

export function toolCountLabel(count: number): string {
    return count === 1 ? "1 tool" : `${count} tools`;
}

export function summaryTokensLine(tokens: number): string {
    return `About ${tokenCount(tokens)} tokens of tools sent with each request`;
}

export function summaryCountsLine(totals: ToolTotals): string {
    return `${toolCountLabel(totals.tools)} in ${totals.groups} ${totals.groups === 1 ? "group" : "groups"}`;
}

/** The group menu's value: its own entry, else what its changeable tools do. A server with no tools yet loads them all once it connects. */
export function groupMenuValue(group: ToolSettingsGroup): MenuValue {
    if (group.setting !== undefined) return group.setting;
    const changeable = group.tools.filter(isChangeable);
    const pool = changeable.length > 0 ? changeable : group.tools;
    if (pool.every((tool) => tool.state === "always")) return "always";
    if (pool.every((tool) => tool.state === "on_demand")) return "on_demand";
    if (pool.every((tool) => tool.state === "off")) return "off";
    return "mixed";
}

/** The menu value a tool's button shows. A blocked tool shows Off, whatever its entry says. */
export function toolButtonValue(tool: ToolSettingsTool): ToolMenuPick {
    if (isBlocked(tool)) return "off";
    return tool.setting ?? "group";
}

export function differentToolCount(group: ToolSettingsGroup): number {
    return group.tools.filter((tool) => tool.setting !== undefined && tool.setting !== group.setting).length;
}

/** The muted line for the off tools the group's note may name, from the reason with the most tools. */
export function partlyOffNote(group: ToolSettingsGroup): string | undefined {
    const counts = new Map<ToolOffReason, number>();
    for (const tool of group.tools) {
        if (tool.state !== "off" || tool.reason === undefined || NOTE_PHRASES[tool.reason] === undefined) continue;
        counts.set(tool.reason, (counts.get(tool.reason) ?? 0) + 1);
    }
    let best: { reason: ToolOffReason; count: number } | undefined;
    for (const [reason, count] of counts) {
        if (best === undefined || count > best.count) best = { reason, count };
    }
    if (best === undefined) return undefined;
    const verb = best.count === 1 ? "is" : "are";
    const noun = best.count === 1 ? "tool" : "tools";
    const other = sentTools(group).length > 0 ? "other " : "";
    return `${best.count} ${other}${group.name} ${noun} ${verb} ${NOTE_PHRASES[best.reason] ?? ""}`;
}

export function groupNotes(group: ToolSettingsGroup): readonly string[] {
    const notes: string[] = [];
    const differing = differentToolCount(group);
    if (differing > 0) notes.push(`${differing === 1 ? "1 tool" : `${differing} tools`} set differently`);
    const partly = partlyOffNote(group);
    if (partly !== undefined) notes.push(partly);
    return notes;
}

export function groupHasSetting(group: ToolSettingsGroup): boolean {
    return group.setting !== undefined || group.tools.some((tool) => tool.setting !== undefined);
}

export function toolReason(tool: ToolSettingsTool): string | undefined {
    return tool.state === "off" && tool.reason !== undefined ? reasonLabel(tool.reason) : undefined;
}

/** Whether the group's name or one of its tools matches the query, ignoring case. */
export function filterGroup(group: ToolSettingsGroup, query: string): GroupFilter {
    const needle = query.trim().toLowerCase();
    if (needle === "") return { visible: true, toolsMatch: false, tools: group.tools };
    if (group.name.toLowerCase().includes(needle) || group.key.toLowerCase().includes(needle)) {
        return { visible: true, toolsMatch: false, tools: group.tools };
    }
    const tools = group.tools.filter((tool) => tool.name.toLowerCase().includes(needle));
    return { visible: tools.length > 0, toolsMatch: tools.length > 0, tools };
}

export function omittedLine(count: number): string | undefined {
    if (count <= 0) return undefined;
    return `${count} more ${count === 1 ? "tool is" : "tools are"} not shown.`;
}

export function unknownDescription(entry: UnknownToolSetting): string {
    const missing = entry.kind === "group"
        ? "No installed tool group or connected server has this name."
        : "No installed tool or connected server has a tool by this name.";
    return `Set to ${valueLabel(entry.setting)} in config.json. ${missing}`;
}

export function groupPickPatch(key: string, value: ToolLoadingValue): ToolLoadingPatch {
    return { groups: { [key]: value } };
}

/** Clears the group's entry and every tool entry under it, in one patch. */
export function groupResetPatch(group: ToolSettingsGroup): ToolLoadingPatch {
    const tools: Record<string, null> = {};
    for (const tool of group.tools) {
        if (tool.setting !== undefined) tools[tool.name] = null;
    }
    return { groups: { [group.key]: null }, tools };
}

export function toolPickPatch(tool: ToolSettingsTool, pick: ToolMenuPick): ToolLoadingPatch {
    return { tools: { [tool.name]: pick === "group" ? null : pick } };
}

export function unknownRemovePatch(entry: UnknownToolSetting): ToolLoadingPatch {
    return entry.kind === "group" ? { groups: { [entry.name]: null } } : { tools: { [entry.name]: null } };
}

/** The new list with its groups where they already are on screen, so a row does not move when its size changes. New groups go last. */
export function inShownOrder(next: ToolSettings, shown: ToolSettings | undefined): ToolSettings {
    if (shown === undefined) return next;
    const places = new Map(shown.groups.map((group, index) => [group.key, index]));
    const place = (group: ToolSettingsGroup): number => places.get(group.key) ?? places.size;
    return { ...next, groups: [...next.groups].sort((left, right) => place(left) - place(right)) };
}

import type { ToolSettingsGroup } from "../../../../../../src/host/tool-settings.ts";
import { tokenCount } from "../../../session/notices.ts";
import { LOADER_TOOL_COUNT, onDemandTokens, onDemandTools, sentTokens, sentTools, toolCountLabel } from "./tool-settings-logic.ts";

/** Group blocks per kind in the bar. The rest fold into one block, so the bar never overflows. */
export const BAR_BLOCK_CAP = 24;

/** A name is printed inside a block wider than this share of the bar. */
const NAME_SHARE = 0.1;

/** The shade fades by position from this many percent of the link colour. */
const SHADE_FLOOR = 38;
const SHADE_STEP = 9;

export interface BarPart {
    readonly key: string;
    readonly name: string;
    readonly tools: number;
    readonly tokens: number;
    /** Striped: tokens that load only when needed. */
    readonly waiting: boolean;
    /** The group row a pick highlights. Absent for loaders and folded blocks. */
    readonly groupKey?: string;
}

function largestFirst(parts: readonly BarPart[]): BarPart[] {
    return parts.filter((part) => part.tokens > 0).sort((left, right) => right.tokens - left.tokens);
}

function sentGroupParts(groups: readonly ToolSettingsGroup[]): BarPart[] {
    return groups.map((group) => ({
        key: `sent:${group.key}`,
        name: group.name,
        tools: sentTools(group).length,
        tokens: sentTokens(group),
        waiting: false,
        groupKey: group.key,
    }));
}

function waitingGroupParts(groups: readonly ToolSettingsGroup[]): BarPart[] {
    return groups.map((group) => ({
        key: `waiting:${group.key}`,
        name: group.name,
        tools: onDemandTools(group).length,
        tokens: onDemandTokens(group),
        waiting: true,
        groupKey: group.key,
    }));
}

function foldBeyondCap(parts: readonly BarPart[], waiting: boolean): BarPart[] {
    if (parts.length <= BAR_BLOCK_CAP) return [...parts];
    const kept = parts.slice(0, BAR_BLOCK_CAP - 1);
    const folded = parts.slice(BAR_BLOCK_CAP - 1);
    const more: BarPart = {
        key: waiting ? "more:waiting" : "more:sent",
        name: `${folded.length} more groups`,
        tools: folded.reduce((total, part) => total + part.tools, 0),
        tokens: folded.reduce((total, part) => total + part.tokens, 0),
        waiting,
    };
    return [...kept, more];
}

/** The bar's blocks: sent parts largest first (loaders among them), then the parts loaded when needed. Zero-token parts draw nothing. */
export function barParts(groups: readonly ToolSettingsGroup[], loaderTokens?: number): BarPart[] {
    const sent = foldBeyondCap(largestFirst(sentGroupParts(groups)), false);
    const waiting = foldBeyondCap(largestFirst(waitingGroupParts(groups)), true);
    if (loaderTokens === undefined) return [...sent, ...waiting];
    const loaders: BarPart = { key: "loading", name: "Loading tools", tools: LOADER_TOOL_COUNT, tokens: loaderTokens, waiting: false };
    const larger = sent.filter((part) => part.tokens >= loaderTokens);
    const smaller = sent.filter((part) => part.tokens < loaderTokens);
    return [...larger, loaders, ...smaller, ...waiting];
}

export function wholeOfParts(parts: readonly BarPart[]): number {
    return parts.reduce((total, part) => total + part.tokens, 0);
}

export function showsName(part: BarPart, whole: number): boolean {
    return part.tokens > whole * NAME_SHARE;
}

/** The fill's depth in percent of the link colour, by the block's position in the bar. */
export function shadeDepth(index: number): number {
    return Math.max(SHADE_FLOOR, 100 - index * SHADE_STEP);
}

export function partLabel(part: BarPart): string {
    const when = part.waiting ? " when loaded" : "";
    return `${part.name}, ${toolCountLabel(part.tools)}, about ${tokenCount(part.tokens)} tokens${when}`;
}

import type { BoardElement } from "./types";
import { isLabelElement } from "./create";

export type DescribeOptions = { limit?: number };

export type DescribeResult = { text: string; omitted: number };

export function describeBoard(
    elements: BoardElement[],
    title: string,
    rev: number,
    options: DescribeOptions = {},
): DescribeResult {
    const limit = options.limit ?? Number.POSITIVE_INFINITY;
    const live = elements.filter((element) => !element.isDeleted);
    const liveIds = new Set(live.map((element) => element.id));
    const labels = labelsByContainer(live, liveIds);
    const rows = live.filter((element) => !(isLabelElement(element) && liveIds.has(element.containerId ?? "")));
    const shown = rows.slice(0, limit);
    const lines = [`${title} (rev ${rev})`, ...shown.map((element) => describeElement(element, labels))];
    const omitted = rows.length - shown.length;
    if (omitted > 0) {
        lines.push(`... ${omitted} more elements not shown`);
    }
    return { text: lines.join("\n"), omitted };
}

function labelsByContainer(live: BoardElement[], liveIds: Set<string>): Map<string, string> {
    const labels = new Map<string, string>();
    for (const element of live) {
        if (isLabelElement(element) && liveIds.has(element.containerId ?? "")) {
            labels.set(element.containerId ?? "", element.text);
        }
    }
    return labels;
}

function describeElement(element: BoardElement, labels: Map<string, string>): string {
    if (element.type === "arrow") {
        const from = element.startBinding?.elementId ?? "?";
        const to = element.endBinding?.elementId ?? "?";
        return `${element.id} arrow ${from} -> ${to}`;
    }
    const text = element.type === "text" ? element.text : (labels.get(element.id) ?? "");
    return `${element.id} ${element.type} "${text}" at ${Math.round(element.x)},${Math.round(element.y)} size ${Math.round(element.width)}x${Math.round(element.height)}`;
}

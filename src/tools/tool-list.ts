/** What load_tools returns for a group too large to load whole. */
import { estimateTextTokens } from "../model/token-estimate.ts";
import type { ModelTool } from "../model/types.ts";
import { redactSecrets } from "./home-secrets.ts";

export const TOO_LARGE = " is too large to load whole. These are its tools.";

// A description cut shorter than this says nothing, so the list keeps names only.
const SHORTEST_DESCRIPTION = 16;

/** Names come from outside. Each stays on one line and is never cut, so it can be loaded. */
export function listedName(name: string): string {
    return name.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

export function toolList(group: string, tools: readonly ModelTool[], limitTokens: number): string {
    const header = `${group}${TOO_LARGE} Load the ones you need with load_tools, giving the group and the tool's name.`;
    const fits = (lines: readonly string[]) => estimateTextTokens([header, ...lines].join("\n")) <= limitTokens;
    // Redacted before any cut, which could otherwise leave part of a secret.
    const entries = tools.map((tool) => ({
        name: listedName(tool.name),
        description: Array.from(listedName(redactSecrets(tool.description))),
    }));
    const described = (length: number) => entries.map((entry) => {
        const description = entry.description.slice(0, length).join("").trimEnd();
        return description === "" ? `- ${entry.name}` : `- ${entry.name}: ${description}`;
    });

    const longest = Math.max(...entries.map((entry) => entry.description.length));
    const length = largest(longest, (candidate) => fits(described(candidate)));
    if (length >= Math.min(SHORTEST_DESCRIPTION, longest) && fits(described(length))) {
        return [header, ...described(length)].join("\n");
    }

    const names = entries.map((entry) => `- ${entry.name}`);
    if (fits(names)) return [header, ...names].join("\n");

    const cut = (count: number) => [...names.slice(0, count), `- and ${names.length - count} more`];
    const shown = largest(names.length - 1, (count) => fits(cut(count)));
    return [header, ...cut(shown)].join("\n");
}

/** The largest number from 0 to `max` that fits, or 0. Smaller numbers must fit whenever larger ones do. */
function largest(max: number, fits: (value: number) => boolean): number {
    let low = 0;
    let high = max;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fits(middle)) low = middle;
        else high = middle - 1;
    }
    return low;
}

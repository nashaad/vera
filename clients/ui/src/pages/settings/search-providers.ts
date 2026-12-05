import type { SearchProviderChoice, SearchProviderKeySource } from "../../protocol/search-providers.ts";

// The row's key line. "none" draws nothing.
export function keySourceLabel(provider: { readonly keySource: SearchProviderKeySource; readonly keyEnv?: string }): string {
    switch (provider.keySource) {
        case "saved": return "Key saved";
        case "environment": return provider.keyEnv === undefined ? "Key from the environment" : `Key from ${provider.keyEnv}`;
        case "missing": return "No key";
        case "none": return "";
    }
}

const BUILT_IN_NOTES: Readonly<Record<string, string>> = {
    exa: "$10 free credit a month, no card needed",
    brave: "$5 free credit a month, card required",
};

// The line under a provider that is loaded but not connected.
export function serviceDescription(provider: SearchProviderChoice): string | undefined {
    const note = BUILT_IN_NOTES[provider.id];
    if (note !== undefined) return note;
    if (provider.keyEnv !== undefined) return `Uses ${provider.keyEnv}`;
    return undefined;
}

export function canMove(index: number, count: number, direction: "up" | "down"): boolean {
    return direction === "up" ? index > 0 : index >= 0 && index < count - 1;
}

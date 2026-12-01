import type { SearchProviderChoice, SearchProviderKeySource } from "../../protocol/search-providers.ts";

// How a provider's key is supplied, in the words the terminal uses.
export function keySourceLabel(provider: { readonly keySource: SearchProviderKeySource; readonly keyEnv?: string }): string {
    switch (provider.keySource) {
        case "saved": return "Saved key";
        case "environment": return provider.keyEnv === undefined ? "Environment key" : `Environment: ${provider.keyEnv}`;
        case "missing": return "Key missing";
        case "none": return "No key required";
    }
}

// The line under a provider that is loaded but not connected.
export function availabilityLabel(provider: SearchProviderChoice): string {
    if (!provider.requiresKey && provider.keySource === "none") return "No key needed";
    if (provider.keySource === "saved") return "Saved key";
    if (provider.keySource === "environment") return provider.keyEnv === undefined ? "Uses an environment key" : `Uses ${provider.keyEnv}`;
    return "Needs an API key";
}

export function canMove(index: number, count: number, direction: "up" | "down"): boolean {
    return direction === "up" ? index > 0 : index >= 0 && index < count - 1;
}

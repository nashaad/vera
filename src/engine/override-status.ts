// The two status words a client shows beside a context lever.

export interface OverrideStatus {
    readonly source: "set" | "default";
    readonly reads: "live" | "inert";
}

export function overrideStatus(
    fact: { readonly source: "configured" | "default"; readonly inert?: string } | undefined,
): OverrideStatus {
    return {
        source: fact?.source === "configured" ? "set" : "default",
        reads: fact?.inert === undefined ? "live" : "inert",
    };
}

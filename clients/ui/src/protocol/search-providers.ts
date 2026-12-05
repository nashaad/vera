// The wire shapes for the Settings > Web search section. Keys never come back from the host or the main
// process; the window sends one only when saving it.
export type SearchProviderKeySource = "saved" | "environment" | "missing" | "none";

// A connected provider, in fallback order.
export interface SearchProviderRow {
    readonly id: string;
    readonly label: string;
    readonly requiresKey: boolean;
    // The variable read when no key is saved.
    readonly keyEnv?: string;
    readonly enabled: boolean;
    readonly keySource: SearchProviderKeySource;
    // A built-in provider can be removed from the list; an extension's provider leaves when the extension does.
    readonly removable: boolean;
}

// A provider that is loaded but not connected yet.
export interface SearchProviderChoice {
    readonly id: string;
    readonly label: string;
    readonly requiresKey: boolean;
    readonly keyEnv?: string;
    readonly keySource: SearchProviderKeySource;
}

export interface SearchProvidersState {
    readonly providers: readonly SearchProviderRow[];
    readonly available: readonly SearchProviderChoice[];
    // False when the host is not running: only keys saved in this home are shown.
    readonly hostRunning: boolean;
    // The host said where each key comes from, including its own environment. An older host does not.
    readonly keySourcesReported: boolean;
}

export type SearchProvidersResult =
    | { readonly ok: true; readonly state: SearchProvidersState }
    | { readonly ok: false; readonly reason: string };

export type SearchProviderAction =
    | { readonly kind: "connect"; readonly id: string; readonly key?: string }
    | { readonly kind: "remove"; readonly id: string }
    | { readonly kind: "move"; readonly id: string; readonly direction: "up" | "down" }
    | { readonly kind: "enable"; readonly id: string; readonly enabled: boolean }
    | { readonly kind: "setKey"; readonly id: string; readonly key: string }
    | { readonly kind: "removeKey"; readonly id: string };

export type SearchProviderVerifyResult =
    | { readonly ok: true; readonly count: number }
    | { readonly ok: false; readonly reason: string };

// A search key is a short token; anything longer is refused rather than written.
export const MAX_SEARCH_PROVIDER_KEY_CHARS = 512;

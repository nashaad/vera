import { ipcMain, type WebContents } from "electron";

import { parseProviderInfo } from "../../../src/core-extensions/web-search/providers.ts";
import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import type { VeraSearchProviderInfo } from "../../../src/sdk/extensions.ts";
import { CHANNELS } from "./channels.ts";
import {
    changeSearchProviders,
    parseSearchProviderAction,
    readSearchProviders,
    SEARCH_EXTENSION_ID,
    verifySearchProvider,
    type SearchProviderHost,
} from "./search-providers.ts";
import type {
    SearchProvidersResult,
    SearchProviderVerifyResult,
} from "../../ui/src/protocol/search-providers.ts";

const PROVIDER_ID_CHARS = 80;
const NOT_THE_WINDOW = "That window cannot change search providers.";
const NOT_RUNNING = "The host is not running. Restart Vera and try again.";

/** The host requests this window needs: the loaded providers, and one real search for Verify. */
function hostSearchProviders(socketPath: string): SearchProviderHost {
    return {
        providers: async (signal): Promise<readonly VeraSearchProviderInfo[]> => parseProviderInfo(
            await requestExtensionThroughHost(socketPath, SEARCH_EXTENSION_ID, "providers", null, signal),
        ),
        verify: async (id, signal) => {
            const value = await requestExtensionThroughHost(socketPath, SEARCH_EXTENSION_ID, "verify", { id }, signal);
            const count = value !== null && typeof value === "object" ? (value as { count?: unknown }).count : undefined;
            return typeof count === "number" ? count : 0;
        },
    };
}

export interface SearchProviderWiring {
    readonly home: () => string;
    readonly socketPath: () => string | undefined;
    readonly fromWindow: (event: { readonly sender: WebContents }) => boolean;
}

// Reads and writes the same providers.json and auth.json entries the terminal's /search-providers uses.
export function registerSearchProviderHandlers({ home, socketPath, fromWindow }: SearchProviderWiring): void {
    const refused: SearchProvidersResult = { ok: false, reason: NOT_THE_WINDOW };
    const unattached: SearchProvidersResult = { ok: false, reason: NOT_RUNNING };

    ipcMain.handle(CHANNELS.searchProvidersRead, async (event): Promise<SearchProvidersResult> => {
        const socket = socketPath();
        if (!fromWindow(event)) return refused;
        if (socket === undefined) return unattached;
        return readSearchProviders(home(), hostSearchProviders(socket));
    });

    ipcMain.handle(CHANNELS.searchProvidersChange, async (event, value: unknown): Promise<SearchProvidersResult> => {
        const action = parseSearchProviderAction(value);
        const socket = socketPath();
        if (!fromWindow(event)) return refused;
        if (action === undefined) return { ok: false, reason: "Invalid search provider change." };
        if (socket === undefined) return unattached;
        return changeSearchProviders(home(), hostSearchProviders(socket), action);
    });

    ipcMain.handle(CHANNELS.searchProviderVerify, async (event, value: unknown): Promise<SearchProviderVerifyResult> => {
        const id = typeof value === "string" && value.length > 0 && value.length <= PROVIDER_ID_CHARS ? value : undefined;
        const socket = socketPath();
        if (!fromWindow(event)) return { ok: false, reason: NOT_THE_WINDOW };
        if (id === undefined) return { ok: false, reason: "Invalid search provider." };
        if (socket === undefined) return { ok: false, reason: NOT_RUNNING };
        return verifySearchProvider(hostSearchProviders(socket), id);
    });
}

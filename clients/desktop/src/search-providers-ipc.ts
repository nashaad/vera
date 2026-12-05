import { ipcMain, type WebContents } from "electron";

import { parseProviderInfo, type SearchProviderInfo } from "../../../src/core-extensions/web-search/providers.ts";
import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import { CHANNELS } from "./channels.ts";
import {
    changeSearchProviders,
    HostUnreachableError,
    isHostConnectionFailure,
    parseSearchProviderAction,
    readSearchProviders,
    SEARCH_EXTENSION_ID,
    verifySearchProvider,
    type SearchExtensionConfig,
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
        providers: (signal) => throughHost(async (): Promise<readonly SearchProviderInfo[]> => parseProviderInfo(
            await requestExtensionThroughHost(socketPath, SEARCH_EXTENSION_ID, "providers", null, signal),
        )),
        verify: (id, signal) => throughHost(async () => {
            const value = await requestExtensionThroughHost(socketPath, SEARCH_EXTENSION_ID, "verify", { id }, signal);
            const count = value !== null && typeof value === "object" ? (value as { count?: unknown }).count : undefined;
            return typeof count === "number" ? count : 0;
        }),
    };
}

// Only a failure to reach or keep the host means the host is not running; a provider's own error is its answer.
async function throughHost<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        if (isHostConnectionFailure(error)) throw new HostUnreachableError();
        throw error;
    }
}

const down: SearchProviderHost = {
    providers: async () => { throw new HostUnreachableError(); },
    verify: async () => { throw new HostUnreachableError(); },
};

export interface SearchProviderWiring {
    readonly home: () => string;
    readonly socketPath: () => string | undefined;
    readonly fromWindow: (event: { readonly sender: WebContents }) => boolean;
    readonly extensionConfig: SearchExtensionConfig;
}

// Reads and writes the same providers.json and auth.json entries the terminal's /search-providers uses.
export function registerSearchProviderHandlers({ home, socketPath, fromWindow, extensionConfig }: SearchProviderWiring): void {
    const refused: SearchProvidersResult = { ok: false, reason: NOT_THE_WINDOW };

    ipcMain.handle(CHANNELS.searchProvidersRead, async (event): Promise<SearchProvidersResult> => {
        if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) return refused;
        const socket = socketPath();
        return readSearchProviders(home(), socket === undefined ? down : hostSearchProviders(socket), extensionConfig);
    });

    ipcMain.handle(CHANNELS.searchProvidersChange, async (event, value: unknown): Promise<SearchProvidersResult> => {
        if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) return refused;
        const action = parseSearchProviderAction(value);
        if (action === undefined) return { ok: false, reason: "Invalid search provider change." };
        const socket = socketPath();
        return changeSearchProviders(home(), socket === undefined ? down : hostSearchProviders(socket), extensionConfig, action);
    });

    ipcMain.handle(CHANNELS.searchProviderVerify, async (event, value: unknown): Promise<SearchProviderVerifyResult> => {
        if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) return { ok: false, reason: NOT_THE_WINDOW };
        const id = typeof value === "string" && value.length > 0 && value.length <= PROVIDER_ID_CHARS ? value : undefined;
        if (id === undefined) return { ok: false, reason: "Invalid search provider." };
        const socket = socketPath();
        if (socket === undefined) return { ok: false, reason: NOT_RUNNING };
        return verifySearchProvider(hostSearchProviders(socket), id);
    });
}

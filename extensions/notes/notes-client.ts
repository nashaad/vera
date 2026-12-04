import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { callNotesProcess, isStaleEndpoint, parseEndpoint, type NotesEndpoint } from "./process-wire.ts";

const ENDPOINT_TIMEOUT_MS = 30_000;

export interface NotesClient {
    request(name: string, payload: JsonValue | undefined, signal: AbortSignal): Promise<JsonValue>;
}

const clients = new WeakMap<VeraAnnexPageApi, NotesClient>();

// The host hands out the address once; after that a page talks to the Notes process without crossing the host.
export function notesClient(page: VeraAnnexPageApi): NotesClient {
    let client = clients.get(page);
    if (client === undefined) {
        client = createNotesClient(page);
        clients.set(page, client);
    }
    return client;
}

function createNotesClient(page: VeraAnnexPageApi): NotesClient {
    let endpoint: Promise<NotesEndpoint> | undefined;
    const current = (): Promise<NotesEndpoint> => {
        if (endpoint === undefined) {
            const asking = page.host.request("endpoint", null, AbortSignal.timeout(ENDPOINT_TIMEOUT_MS)).then(parseEndpoint);
            endpoint = asking;
            asking.catch(() => {
                if (endpoint === asking) endpoint = undefined;
            });
        }
        return endpoint;
    };
    return {
        async request(name, payload, signal) {
            const used = current();
            try {
                return await callNotesProcess(await used, name, payload, signal);
            } catch (error) {
                if (!isStaleEndpoint(error)) throw error;
                if (endpoint === used) endpoint = undefined;
                return await callNotesProcess(await current(), name, payload, signal);
            }
        },
    };
}

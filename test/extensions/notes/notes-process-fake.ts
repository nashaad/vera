import { randomBytes } from "node:crypto";

import { NotesProcess } from "../../../extensions/notes/notes-process.ts";
import { answerNotesRequest } from "../../../extensions/notes/process-server.ts";
import type { NotesRequestContext } from "../../../extensions/notes/runtime.ts";
import { callNotesProcess, callerOf, NOTES_PROCESS_MAX_BODY_BYTES, signCaller, type NotesEndpoint } from "../../../extensions/notes/process-wire.ts";
import type { VeraExtensionRequestContext } from "../../../src/sdk/extensions.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";

export type FakeNotesAnswer = (name: string, payload: any, signal: AbortSignal, context: NotesRequestContext) => unknown;

export interface FakeNotesHost {
    request(name: string, payload: JsonValue | undefined, signal?: AbortSignal): Promise<JsonValue>;
    endpoint(context?: VeraExtensionRequestContext): NotesEndpoint;
    dispose(): void;
}

const PAGE_ORIGIN = { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } as const;

// Serves answer over the real Notes wire, so page routes exercise the HTTP client, tokens and error mapping.
export function fakeNotesHost(answer: FakeNotesAnswer): FakeNotesHost {
    const secret = randomBytes(32).toString("hex");
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        maxRequestBodySize: NOTES_PROCESS_MAX_BODY_BYTES,
        fetch: (request) => answerNotesRequest(request, secret, {
            handle: async (name, payload, context) => await answer(name, payload, context.signal, context) as JsonValue,
        }, () => {}),
    });
    const endpoint = (context?: VeraExtensionRequestContext): NotesEndpoint => ({
        url: `http://127.0.0.1:${server.port}`, token: signCaller(secret, context ? callerOf(context) : { origin: PAGE_ORIGIN }),
    });
    return {
        async request(name, payload, signal) {
            if (name === "endpoint") {
                const address = endpoint();
                return { url: address.url, token: address.token };
            }
            const requestSignal = signal ?? new AbortController().signal;
            return await answer(name, payload, requestSignal, { signal: requestSignal, origin: PAGE_ORIGIN }) as JsonValue;
        },
        endpoint,
        dispose() { server.stop(true); },
    };
}

export function useFakeNotesProcess(host: FakeNotesHost): () => void {
    const originalEndpoint = NotesProcess.prototype.endpoint;
    const originalRequest = NotesProcess.prototype.request;
    NotesProcess.prototype.endpoint = async (context) => host.endpoint(context);
    NotesProcess.prototype.request = async (name, payload, context) => callNotesProcess(
        host.endpoint(context), name, payload, context?.signal ?? new AbortController().signal,
    );
    return () => {
        NotesProcess.prototype.endpoint = originalEndpoint;
        NotesProcess.prototype.request = originalRequest;
    };
}

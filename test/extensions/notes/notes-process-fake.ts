import { randomBytes } from "node:crypto";

import { answerNotesRequest } from "../../../extensions/notes/process-server.ts";
import { NOTES_PROCESS_MAX_BODY_BYTES, signCaller } from "../../../extensions/notes/process-wire.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";

export type FakeNotesAnswer = (name: string, payload: any, signal: AbortSignal) => unknown;

export interface FakeNotesHost {
    request(name: string, payload: JsonValue | undefined, signal?: AbortSignal): Promise<JsonValue>;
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
            handle: async (name, payload, context) => await answer(name, payload, context.signal) as JsonValue,
        }, () => {}),
    });
    server.unref();
    const endpoint = { url: `http://127.0.0.1:${server.port}`, token: signCaller(secret, { origin: PAGE_ORIGIN }) };
    return {
        async request(name, payload, signal) {
            if (name === "endpoint") return endpoint;
            return await answer(name, payload, signal ?? new AbortController().signal) as JsonValue;
        },
    };
}

import type { JsonValue } from "../sdk/json.ts";
import { ExtensionRequestError, isExtensionRequestErrorCode } from "../extensions/request-error.ts";
import { connectHost } from "./connection.ts";
import type { ExtensionCall, ExtensionPageRequest, ExtensionRequest } from "./extension-request-protocol.ts";

export interface ExtensionRequestOptions {
    /** Largest reply line the client reads before it fails; the host default applies when absent. */
    readonly maxLineBytes?: number;
}

/** Sends one extension request on its own connection. Closing it cancels the handler. */
export async function requestExtensionThroughHost(
    socketPath: string,
    extensionId: string,
    name: string,
    payload: JsonValue,
    signal: AbortSignal,
    options?: ExtensionRequestOptions,
): Promise<JsonValue> {
    return sendExtensionRequest(socketPath, { type: "extension_request", extensionId, name, payload }, signal, options);
}

export async function requestExtensionPageThroughHost(
    socketPath: string,
    credential: string | undefined,
    extensionId: string,
    pageId: string,
    name: string,
    payload: JsonValue,
    signal: AbortSignal,
): Promise<JsonValue> {
    return sendExtensionRequest(socketPath, {
        type: "extension_page_request",
        ...(credential === undefined ? {} : { credential }),
        extensionId,
        pageId,
        name,
        payload,
    }, signal);
}

export async function callExtensionThroughHost(
    socketPath: string,
    credential: string | undefined,
    callerExtensionId: string,
    extensionId: string,
    name: string,
    payload: JsonValue,
    signal: AbortSignal,
): Promise<JsonValue> {
    return sendExtensionRequest(socketPath, {
        type: "extension_call",
        ...(credential === undefined ? {} : { credential }),
        callerExtensionId,
        extensionId,
        name,
        payload,
    }, signal);
}

async function sendExtensionRequest(
    socketPath: string,
    request: ExtensionRequest | ExtensionCall | ExtensionPageRequest,
    signal: AbortSignal,
    options: ExtensionRequestOptions = {},
): Promise<JsonValue> {
    const connection = await connectHost({
        socketPath,
        signal,
        ...(options.maxLineBytes === undefined ? {} : { maxLineBytes: options.maxLineBytes }),
    });
    let abort: (() => void) | undefined;
    try {
        const cancelled = new Promise<never>((_, reject) => {
            abort = () => reject(signal.reason ?? new Error("Cancelled"));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
        });
        const response = await Promise.race([
            (async () => {
                await connection.send(request);
                return connection.receive();
            })(),
            cancelled,
        ]);
        const record = typeof response === "object" && response !== null
            ? response as Record<string, unknown>
            : undefined;
        if (record?.type === "extension_response" && "value" in record) return record.value as JsonValue;
        if (record?.type === "extension_request_failed" && typeof record.message === "string") {
            if (request.type !== "extension_request" && record.code !== undefined) {
                if (!isExtensionRequestErrorCode(record.code)) {
                    throw new Error("The host returned an invalid extension request error");
                }
                throw new ExtensionRequestError(record.code, record.message);
            }
            throw new Error(record.message);
        }
        throw new Error("The host did not answer the extension request");
    } finally {
        if (abort !== undefined) signal.removeEventListener("abort", abort);
        connection.close();
    }
}

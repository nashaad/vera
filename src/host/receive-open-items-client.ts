import type { OpenTarget } from "../open-target.ts";
import { connectHost, type HostConnection } from "./connection.ts";
import { isOpenTarget } from "../open-target.ts";
import { plainOpenItemMessage, type OpenItemAnswer } from "./open-items.ts";

export interface OpenItemsReceiver {
    close(): void;
}

// The host is older than open requests, so asking it again cannot help.
export class OpenItemsUnsupportedError extends Error {}

// Keeps one connection open and answers each request the host forwards.
// onClose runs once when the connection ends for any reason other than close().
export async function receiveOpenItems(
    socketPath: string,
    onRequest: (target: OpenTarget) => Promise<OpenItemAnswer>,
    onClose: () => void,
): Promise<OpenItemsReceiver> {
    const connection = await connectHost({ socketPath });
    let closedByCaller = false;
    try {
        await connection.send({ type: "receive_open_items" });
        const first = await connection.receive();
        if ((first as { readonly type?: unknown } | null)?.type !== "open_items_receiving") {
            throw new OpenItemsUnsupportedError("The host does not forward open requests");
        }
    } catch (error) {
        connection.close();
        throw error;
    }
    void readRequests(connection, socketPath, onRequest).finally(() => {
        if (!closedByCaller) onClose();
    });
    return {
        close(): void {
            closedByCaller = true;
            connection.close();
        },
    };
}

async function readRequests(
    connection: HostConnection,
    socketPath: string,
    onRequest: (target: OpenTarget) => Promise<OpenItemAnswer>,
): Promise<void> {
    while (true) {
        let frame: unknown;
        try {
            frame = await connection.receive();
        } catch {
            return;
        }
        const request = readRequest(frame);
        if (request !== undefined) void answerRequest(socketPath, request.requestId, request.target, onRequest);
    }
}

async function answerRequest(
    socketPath: string,
    requestId: string,
    target: OpenTarget,
    onRequest: (target: OpenTarget) => Promise<OpenItemAnswer>,
): Promise<void> {
    const outcome = plainAnswer(await onRequest(target).catch(failureFrom));
    try {
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({ type: "answer_open_item", request_id: requestId, outcome });
            await connection.receive();
        } finally {
            connection.close();
        }
    } catch {
        // The host stopped or the request timed out; there is nobody left to answer.
    }
}

function readRequest(frame: unknown): { readonly requestId: string; readonly target: OpenTarget } | undefined {
    if (typeof frame !== "object" || frame === null) return undefined;
    const record = frame as { readonly type?: unknown; readonly request_id?: unknown; readonly target?: unknown };
    if (record.type !== "open_item_requested" || typeof record.request_id !== "string") return undefined;
    return isOpenTarget(record.target) ? { requestId: record.request_id, target: record.target } : undefined;
}

function failureFrom(error: unknown): OpenItemAnswer {
    return { status: "failed", message: error instanceof Error ? error.message : "" };
}

function plainAnswer(answer: OpenItemAnswer): OpenItemAnswer {
    return answer.status === "opened" ? answer : { status: "failed", message: plainOpenItemMessage(answer.message) };
}

import type { ArcOperationParams } from "../../../../../packages/arc/src/operations.ts";
import type { HostArcOperationResults } from "../../../../../src/host/arc-result-types.ts";
import type { DesktopArcOperation, DesktopArcResult, DesktopBridge } from "../../protocol/bridge.ts";

type ArcSourceFailure = Extract<DesktopArcResult<"status">, { ok: false }>;

export type ArcSourceErrorCode = ArcSourceFailure["code"];

export class ArcSourceError extends Error {
    constructor(readonly code: ArcSourceErrorCode, message: string, readonly outcomeUnknown = false) {
        super(message);
        this.name = "ArcSourceError";
    }
}

function cancelled(): Error {
    const error = new Error("Request cancelled.");
    error.name = "AbortError";
    return error;
}

function waitForReply<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return pending;
    if (signal.aborted) return Promise.reject(cancelled());
    return new Promise<T>((resolve, reject) => {
        const abort = () => {
            signal.removeEventListener("abort", abort);
            reject(cancelled());
        };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        pending.then(
            (result) => {
                signal.removeEventListener("abort", abort);
                resolve(result);
            },
            (error: unknown) => {
                signal.removeEventListener("abort", abort);
                reject(error);
            },
        );
    });
}

export function createArcSourceRequest(bridge: Pick<DesktopBridge, "arc">) {
    return async <N extends DesktopArcOperation>(
        name: N,
        params: ArcOperationParams[N],
        options: { readonly signal?: AbortSignal; readonly write?: boolean } = {},
    ): Promise<HostArcOperationResults[N]> => {
        if (options.signal?.aborted) throw cancelled();
        const subject = name.includes("queue") ? "queue" : name.includes("todo") ? "todo" : name.includes("project") ? "project"
            : name.includes("epic") ? "epic" : name.includes("filter") ? "filter" : "task";
        const checkWrite = `The outcome of this write is unknown. Check the ${subject}, then try again if the change is missing.`;
        let reply: DesktopArcResult<N>;
        try {
            reply = await waitForReply(bridge.arc(name, params), options.signal);
        } catch (error) {
            if (error instanceof Error && error.name === "AbortError") throw error;
            const unknown = options.write === true;
            throw new ArcSourceError("transport", unknown
                ? `The connection failed. ${checkWrite}`
                : "The connection to Arc failed.", unknown);
        }
        if (reply.ok) return reply.result;
        const unknown = (reply.code === "transport" || reply.code === "result_too_large") && options.write === true;
        const detail = reply.message.trim() || "The Arc request failed";
        const sentence = /[.!?]$/.test(detail) ? detail : `${detail}.`;
        const genericFailure = /^(?:The )?Arc request failed[.!?]?$/.test(detail);
        throw new ArcSourceError(reply.code, unknown ? (genericFailure ? checkWrite : `${sentence} ${checkWrite}`) : reply.message, unknown);
    };
}

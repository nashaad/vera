import type { OpenTarget } from "../open-target.ts";
import { connectHost, type HostConnection } from "./connection.ts";
import { parseOpenItemAnswer } from "./protocol.ts";
import type { OpenItemOutcome } from "./open-items.ts";

export const OPEN_ITEM_CLIENT_WAIT_MS = 20_000;

export type OpenItemClientOutcome =
    | OpenItemOutcome
    | { readonly status: "unsupported" }
    | { readonly status: "unreachable" };

export async function openItemThroughHost(
    socketPath: string,
    target: OpenTarget,
    waitMs: number = OPEN_ITEM_CLIENT_WAIT_MS,
): Promise<OpenItemClientOutcome> {
    const signal = AbortSignal.timeout(waitMs);
    let connection: HostConnection;
    try {
        connection = await connectHost({ socketPath, signal });
    } catch {
        return signal.aborted ? { status: "no_answer" } : { status: "unreachable" };
    }
    try {
        await connection.send({ type: "open_item", target });
        const reply = await Promise.race([connection.receive(), rejectWhenAborted(signal)]);
        return parseOpenItemResult(reply);
    } catch {
        return signal.aborted ? { status: "no_answer" } : { status: "unsupported" };
    } finally {
        connection.close();
    }
}

function rejectWhenAborted(signal: AbortSignal): Promise<never> {
    return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

export function parseOpenItemResult(value: unknown): OpenItemClientOutcome {
    if (typeof value !== "object" || value === null) return { status: "unsupported" };
    const frame = value as { readonly type?: unknown; readonly outcome?: unknown };
    if (frame.type !== "open_item_result") return { status: "unsupported" };
    const answer = parseOpenItemAnswer(frame.outcome);
    if (answer !== undefined) return answer;
    const status = (frame.outcome as { readonly status?: unknown } | null)?.status;
    return status === "no_window" || status === "no_answer" ? { status } : { status: "unsupported" };
}

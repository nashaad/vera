import type { ArcOperationParams } from "../../../packages/arc/src/index.ts";
import type { DesktopArcOperation, DesktopArcResult } from "../../ui/src/protocol/bridge.ts";
import { isArcArgument, parseArcReply } from "./arc-ipc.ts";

export async function callArc<N extends DesktopArcOperation>(
    socket: string | undefined, name: N, params: Record<string, unknown>,
): Promise<DesktopArcResult<N>> {
    if (!isArcArgument({ name, params })) return { ok: false, code: "invalid_request", message: "Invalid Arc request" };
    if (socket === undefined) return { ok: false, code: "unavailable", message: "The host is not running." };
    const client = await import("../../../src/host/arc-client.ts").catch(() => undefined);
    if (client === undefined) return { ok: false, code: "transport", message: "Arc request failed" };
    try {
        return parseArcReply(name, { ok: true, result: await client.requestArcOperation(socket, name, params as ArcOperationParams[N]) });
    } catch (error) {
        if (error instanceof client.ArcHostError) return parseArcReply(name, { ok: false, code: error.code, message: error.message });
        return { ok: false, code: "transport", message: "Arc request failed" };
    }
}

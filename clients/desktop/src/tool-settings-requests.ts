import { connectHost, type HostConnection } from "../../../src/host/connection.ts";
import type { ToolLoadingPatch, ToolSettings } from "../../../src/host/tool-settings.ts";

const TIMEOUT_MS = 10_000;
const NOT_RUNNING = "The host is not running.";
const NO_ANSWER = "The host did not answer in time.";

export async function readToolSettings(socketPath: string | undefined): Promise<ToolSettings> {
    const reply = await ask(socketPath, { type: "list_tool_settings" });
    if (reply.type !== "tool_settings") throw new Error("This host cannot list tools.");
    return reply.settings as ToolSettings;
}

/** Saves the patch, then reads the list as it stands after the save. Undefined when the save worked and the read did not. */
export async function setToolLoading(socketPath: string | undefined, patch: ToolLoadingPatch): Promise<ToolSettings | undefined> {
    const reply = await ask(socketPath, { type: "override_settings_update", patch: { toolLoading: patch } });
    if (reply.type === "override_settings_update_failed" && reply.reason === "invalid") {
        throw new Error("The host could not save that tool setting.");
    }
    if (reply.type !== "override_settings_update") throw new Error("This host cannot change tool settings.");
    return readToolSettings(socketPath).catch(() => undefined);
}

async function ask(socketPath: string | undefined, request: object): Promise<Record<string, unknown>> {
    if (socketPath === undefined) throw new Error(NOT_RUNNING);
    let connection: HostConnection | undefined;
    try {
        connection = await connectHost({ socketPath });
        await connection.send(request);
        const reply = await connection.receiveWithin(TIMEOUT_MS, NO_ANSWER);
        return typeof reply === "object" && reply !== null ? reply as Record<string, unknown> : {};
    } finally {
        connection?.close();
    }
}

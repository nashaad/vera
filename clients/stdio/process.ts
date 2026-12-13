import { stdin, stdout } from "node:process";

import {
    HOST_CAPABILITY_AGENT_CREATE_OPTIONS,
    HOST_CAPABILITY_SESSION_LIMITS,
    HOST_CAPABILITY_SESSION_UNATTENDED,
    STDIO_CAPABILITIES,
} from "../../src/host/capabilities.ts";
import { listAgentsThroughHost } from "../../src/host/agent-list-client.ts";
import {
    createAgentThroughHost,
    resumeAgentThroughHost,
    type ReadyAgent,
} from "../../src/host/agent-start-client.ts";
import { findOrStartResidentHost, type FindOrStartHostOptions } from "../host/launch.ts";
import { limitsToWire } from "../../src/host/session-limits.ts";
import { requestHostIdentity } from "../../src/host/protocol.ts";
import { hostRequester } from "../../src/host/requester.ts";
import { attachReconnectingAgent } from "../../src/host/reconnecting-agent-client.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import {
    resolveResumeTarget,
} from "../tui/session-target.ts";
import { runAttachedStdioBridge } from "./ndjson-bridge.ts";
import type { StdioStartTarget } from "./args.ts";

export type { StdioCreateTarget, StdioAttachTarget, StdioResumeTarget, StdioStartTarget } from "./args.ts";
export { parseStdioCommand, type StdioParsed, type StdioParseResult } from "./args.ts";

export async function runStdioProcess(
    target: StdioStartTarget,
    launch: Pick<FindOrStartHostOptions, "dispatchedHost" | "lockfile"> = {},
): Promise<void> {
    const buildId = thisProcessBuildId();
    const host = await findOrStartResidentHost({
        ...launch,
        requester: hostRequester("stdio", "startup", target.type === "attach" ? { id: target.agentId } : undefined),
    });
    await requireCreateOptions(host.socket_path, target);
    const agent = await resolveAgent(host.socket_path, target);
    const client = await attachReconnectingAgent({
        socketPath: () => host.socket_path,
        agentId: agent.id,
        buildId,
        requestedCapabilities: STDIO_CAPABILITIES,
        ...(agent.location === undefined ? {} : { initialLocation: agent.location }),
    });
    const stopping = new AbortController();
    const onSignal = (): void => stopping.abort();
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
        await runAttachedStdioBridge(stdin, stdout, client, {
            signal: stopping.signal,
        });
    } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        if (!client.closed) client.close();
    }
}

async function resolveAgent(
    socketPath: string,
    target: StdioStartTarget,
): Promise<Pick<ReadyAgent, "id" | "location">> {
    if (target.type === "create") {
        return await createAgentThroughHost(
            socketPath,
            target.workspace ?? process.cwd(),
            target.approvalMode,
            target.lifetime,
            target.startupProfile ?? "default",
            undefined,
            {
                writeRoots: target.writeRoots,
                readRoots: target.readRoots,
                agent: target.agent,
                model: target.model,
                effort: target.effort,
                unattended: target.unattended === undefined
                    ? undefined
                    : target.unattended.answerTimeoutMs === undefined
                        ? {}
                        : { answer_timeout_ms: target.unattended.answerTimeoutMs },
                limits: target.limits === undefined ? undefined : limitsToWire(target.limits),
            },
        );
    }
    if (target.type === "attach") {
        return { id: target.agentId };
    }

    const resolved = resolveResumeTarget(
        await listAgentsThroughHost(socketPath),
        target.selector,
    );
    return resolved.type === "attach"
        ? { id: resolved.agentId }
        : await resumeAgentThroughHost(
            socketPath,
            resolved.sessionPath,
        );
}

// An older host ignores create options it does not know, so the flags are refused instead of dropped.
async function requireCreateOptions(
    socketPath: string,
    target: StdioStartTarget,
): Promise<void> {
    if (target.type !== "create") return;
    const flags: string[] = [];
    if (target.agent !== undefined) flags.push("--agent");
    if (target.model !== undefined) flags.push("--model");
    if (target.effort !== undefined) flags.push("--effort");
    const limitFlags: string[] = [];
    if (target.limits?.turnDeadlineMs !== undefined) limitFlags.push("--turn-deadline");
    if (target.limits?.maxToolCalls !== undefined) limitFlags.push("--max-tool-calls");
    if (target.limits?.maxSpendUsd !== undefined) limitFlags.push("--max-spend");
    if (flags.length === 0 && target.unattended === undefined && limitFlags.length === 0) return;
    const identity = await requestHostIdentity(socketPath);
    if (flags.length > 0 && identity?.capabilities?.includes(HOST_CAPABILITY_AGENT_CREATE_OPTIONS) !== true) {
        throw new Error(`The running Vera host does not support ${flags.join(", ")}. Update Vera and restart the host.`);
    }
    if (limitFlags.length > 0 && identity?.capabilities?.includes(HOST_CAPABILITY_SESSION_LIMITS) !== true) {
        throw new Error(`The running Vera host does not support ${limitFlags.join(", ")}. Update Vera and restart the host.`);
    }
    if (target.unattended !== undefined && identity?.capabilities?.includes(HOST_CAPABILITY_SESSION_UNATTENDED) !== true) {
        throw new Error("The running Vera host does not support --unattended. Update Vera and restart the host.");
    }
}

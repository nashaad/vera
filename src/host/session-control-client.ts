import { randomUUID } from "node:crypto";

import type { AgentUpdate, SessionNameReplyUpdate } from "../engine/protocol.ts";
import type { ModelSettingsPatch } from "../engine/model-settings.ts";
import { splitModelId } from "../model/pool-file.ts";
import type { AttachedAgentClient } from "./attached-client.ts";
import { listAgentPageThroughHost } from "./agent-list-client.ts";
import { listedTitleOf } from "./agent-registry/session-title.ts";
import { createAgentThroughHost } from "./agent-start-client.ts";
import { attachSettled, receiveWithin, release, withinHostWait } from "./session-attach.ts";

const REPLY_WAIT_MS = 5_000;
// Creating a session starts its worker, so it gets longer than other host replies.
const START_WAIT_MS = 30_000;

export class SessionNameError extends Error {
    constructor(message: string, readonly agentId: string) {
        super(message);
    }
}

export interface StartSessionOptions {
    readonly workspace: string;
    readonly model?: string;
    readonly effort?: string;
    readonly approvalMode?: string;
    readonly agent?: string;
    readonly name?: string;
}

export async function startSessionThroughHost(socketPath: string, options: StartSessionOptions): Promise<string> {
    if (options.name !== undefined) await refuseTakenTitle(socketPath, options.name.trim());
    const ready = await createAgentThroughHost(
        socketPath,
        options.workspace,
        options.approvalMode,
        "durable",
        "default",
        undefined,
        { agent: options.agent, model: options.model, effort: options.effort, signal: AbortSignal.timeout(START_WAIT_MS) },
    );
    if (options.name !== undefined) {
        const requestId = randomUUID();
        const { client } = await attachSettled(socketPath, ready.id);
        try {
            await client.send({ type: "update_session_name", requestId, name: options.name });
            const reply = await awaitReply(client, "session name", (update) => {
                if (!isSessionNameReply(update) || update.requestId !== requestId) return undefined;
                return update;
            });
            if (reply.type === "session_name_rejected") {
                throw new SessionNameError(`Session name was rejected: ${reply.reason}`, ready.id);
            }
        } finally {
            await release(client);
        }
    }
    return ready.id;
}

// Commands find a session by its title, so a second live session with the same title could not be reached by it.
async function refuseTakenTitle(socketPath: string, title: string): Promise<void> {
    let cursor: string | undefined;
    do {
        const page = await listAgentPageThroughHost(socketPath, { live: true, ...(cursor === undefined ? {} : { cursor }) });
        const holder = page.agents.find((agent) => agent.title === listedTitleOf(title));
        if (holder !== undefined) throw new Error(`The live session ${holder.id} already has the name ${title}. Pick another name.`);
        cursor = page.nextCursor;
    } while (cursor !== undefined);
}

export type SendOutcome = "started" | "queued";

export async function sendPromptThroughHost(socketPath: string, agentId: string, text: string): Promise<SendOutcome> {
    if (text.trim().length === 0) throw new Error("Prompt text is empty");
    const session = await attachSettled(socketPath, agentId);
    try {
        const busy = session.history.status !== undefined && session.history.status !== "idle";
        const held = (session.queue?.prompts.length ?? 0) > 0;
        await withinHostWait(session.client.send({ type: "prompt", content: text }), "prompt");
        return busy || held ? "queued" : "started";
    } finally {
        await release(session.client);
    }
}

export type QueueAction = "keep" | "send" | "clear";

export async function interruptThroughHost(socketPath: string, agentId: string, queue: QueueAction): Promise<void> {
    const session = await attachSettled(socketPath, agentId);
    try {
        await session.client.send({ type: "abort" });
        if (queue === "send") {
            await session.client.send({ type: "release_queued_prompts", mode: "all" });
            if ((session.queue?.prompts.length ?? 0) > 0) await awaitNothingHeld(session.client);
        } else if (queue === "clear") {
            // The host withdraws the newest held prompt on each command and ignores the id for targeting.
            const held = session.queue?.prompts.filter((prompt) => prompt.state === "held").length ?? 0;
            for (let index = 0; index < held; index += 1) {
                await session.client.send({ type: "withdraw_queued_prompt", requestId: randomUUID() });
            }
        }
    } finally {
        await release(session.client);
    }
}

export interface ModelChange {
    readonly model?: string;
    readonly effort?: string;
}

export async function setSessionModelThroughHost(socketPath: string, agentId: string, change: ModelChange): Promise<void> {
    if (change.model === undefined && change.effort === undefined) {
        throw new Error("Model change needs a model or an effort");
    }
    const patch: ModelSettingsPatch = {
        ...(change.model === undefined ? {} : parseModelPatch(change.model)),
        ...(change.effort === undefined ? {} : { reasoningEffort: change.effort as ModelSettingsPatch["reasoningEffort"] }),
    };
    const requestId = randomUUID();
    const { client } = await attachSettled(socketPath, agentId);
    try {
        await client.send({ type: "update_session_model_settings", requestId, patch });
        const reply = await awaitReply(client, "model settings", (update) => {
            if (update.type === "model_settings" && update.requestId === requestId) return update;
            if (update.type === "model_settings_rejected" && update.requestId === requestId) return update;
            return undefined;
        });
        if (reply.type === "model_settings_rejected") {
            throw new Error(`Model settings were rejected: ${reply.reason}`);
        }
    } finally {
        await release(client);
    }
}

function parseModelPatch(model: string): Pick<ModelSettingsPatch, "provider" | "model"> {
    const parts = splitModelId(model);
    if (parts === undefined) throw new Error(`Model "${model}" must be provider/model`);
    return { provider: parts.provider, model: parts.model };
}

function isSessionNameReply(update: AgentUpdate): update is SessionNameReplyUpdate {
    return update.type === "session_name" || update.type === "session_name_rejected";
}

// A wait that reads the queue before the release lands would see held prompts and report idle.
async function awaitNothingHeld(client: AttachedAgentClient): Promise<void> {
    const deadline = Date.now() + REPLY_WAIT_MS;
    for (;;) {
        const update = await receiveWithin(client, deadline - Date.now());
        if (update === undefined) return;
        if (update.type === "prompt_queue" && update.queue.prompts.every((prompt) => prompt.state !== "held")) return;
    }
}

async function awaitReply<T extends AgentUpdate>(
    client: AttachedAgentClient,
    what: string,
    pick: (update: AgentUpdate) => T | undefined,
): Promise<T> {
    const deadline = Date.now() + REPLY_WAIT_MS;
    for (;;) {
        const update = await receiveWithin(client, deadline - Date.now());
        if (update === undefined) throw new Error(`Host did not answer the ${what} request`);
        const found = pick(update);
        if (found !== undefined) return found;
    }
}

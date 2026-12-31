import { createInterface } from "node:readline";

import { ImageReadRequestError } from "../../src/host/image-read-requests.ts";
import {
    parseClientCommand,
    type AgentUpdate,
    type ClientCommand,
} from "../../src/engine/protocol.ts";
import { AsyncQueue } from "../../src/engine/async-queue.ts";
import type { MessageChannel } from "../../src/engine/message-channel.ts";
import {
    ExtensionCommandError,
    HistoryPageRequestError,
    PromptRejectedError,
    type AttachedAgentClient,
} from "../../src/host/attached-client.ts";
import {
    HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA,
    HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED,
} from "../../src/host/capabilities.ts";
import {
    HOST_PROTOCOL_VERSION,
    parseAttachedClientMessage,
    type AttachedClientMessage,
} from "../../src/host/protocol.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";

interface NdjsonOutput {
    write(text: string): unknown;
}

export class NdjsonInputEndedError extends Error {
    constructor() {
        super("NDJSON input ended");
        this.name = "NdjsonInputEndedError";
    }
}

export function createNdjsonEngineEndpoint(
    input: NodeJS.ReadableStream,
    output: NdjsonOutput,
): MessageChannel<AgentUpdate, ClientCommand> {
    const incoming = new AsyncQueue<ClientCommand>();
    const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });

    void (async () => {
        try {
            for await (const line of lines) {
                if (line.trim().length === 0) {
                    continue;
                }
                const value: unknown = JSON.parse(line);
                const command = parseClientCommand(value);
                if (command === undefined) {
                    throw new Error("Unknown NDJSON client command");
                }
                incoming.push(command);
            }
            incoming.fail(new NdjsonInputEndedError());
        } catch (error) {
            incoming.fail(error);
        }
    })();

    return {
        send(update): void {
            output.write(`${JSON.stringify(update)}\n`);
        },
        receive(signal?: AbortSignal): Promise<ClientCommand> {
            return incoming.receive(signal);
        },
    };
}

export interface RunAttachedStdioBridgeOptions {
    readonly signal?: AbortSignal;
}

export async function runAttachedStdioBridge(
    input: NodeJS.ReadableStream,
    output: NdjsonOutput,
    client: AttachedAgentClient,
    options: RunAttachedStdioBridgeOptions = {},
): Promise<void> {
    const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
    let stopping = false;
    let detachRequested = false;
    let resolveStop: (() => void) | undefined;
    let rejectStop: ((reason: unknown) => void) | undefined;
    const stopped = new Promise<void>((resolve, reject) => {
        resolveStop = resolve;
        rejectStop = reject;
    });
    writeJson(output, {
        type: "stdio_attached",
        agent_id: client.agentId,
        workspace: client.workspace,
        protocol_version: HOST_PROTOCOL_VERSION,
        build_id: thisProcessBuildId(),
        capabilities: client.capabilities,
        ...(client.sessionId === undefined ? {} : { session_id: client.sessionId }),
        ...(client.sessionPath === undefined ? {} : { session_path: client.sessionPath }),
    });
    writeJson(output, {
        type: "background_agents",
        ...client.backgroundAgents,
    });
    if (client.workIndex !== undefined) {
        writeJson(output, {
            type: "work_index",
            index: client.workIndex,
        });
    }
    const removeBackgroundListener = client.onBackgroundAgents((agents) => {
        writeJson(output, {
            type: "background_agents",
            ...agents,
        });
    });
    const removeWorkIndexListener = client.onWorkIndex((index) => {
        writeJson(output, {
            type: "work_index",
            index,
        });
    });
    if (client.stopWait !== undefined) {
        writeJson(output, client.stopWait);
    }
    const removeStopWaitListener = client.onStopWait((event) => {
        writeJson(output, event);
    });

    const stop = (): void => {
        if (stopping) return;
        stopping = true;
        lines.close();
        resolveStop?.();
    };

    const fail = (error: unknown): void => {
        if (stopping) return;
        stopping = true;
        lines.close();
        rejectStop?.(error);
    };

    const detach = async (): Promise<void> => {
        if (detachRequested) return;
        detachRequested = true;
        await client.detach();
        stop();
    };

    const onAbort = (): void => {
        void detach().catch((error) => {
            rejectStop?.(error);
            stop();
        });
    };
    if (options.signal !== undefined) {
        options.signal.addEventListener("abort", onAbort, { once: true });
        if (options.signal.aborted) onAbort();
    }

    const inputTask = consumeInput();
    const updateTask = forwardUpdates();
    try {
        await Promise.race([inputTask, updateTask, stopped]);
        if (!detachRequested && !client.closed) {
            await detach();
        }
        await Promise.allSettled([inputTask, updateTask]);
    } finally {
        options.signal?.removeEventListener("abort", onAbort);
        removeBackgroundListener();
        removeWorkIndexListener();
        removeStopWaitListener();
        lines.close();
        if (!client.closed) {
            client.close();
        }
    }

    async function consumeInput(): Promise<void> {
        let lineNumber = 0;
        try {
            for await (const line of lines) {
                lineNumber += 1;
                if (stopping) return;
                const message = parseAttachedLine(line);
                if (message === undefined) {
                    writeJson(output, {
                        type: "stdio_rejected",
                        line: lineNumber,
                        reason: rejectionReason(line),
                    });
                    continue;
                }
                if (message.type === "detach") {
                    await detach();
                    return;
                }
                if (message.type === "client_tool_reply") {
                    writeJson(output, { type: "stdio_rejected", line: lineNumber, reason: "client tool replies belong to the providing attachment" });
                    continue;
                }
                if (message.type === "release_attachment") {
                    writeJson(output, {
                        type: "stdio_rejected",
                        line: lineNumber,
                        reason: "attachment release is unavailable over stdio",
                    });
                    continue;
                }
                if (message.type === "list_extension_commands") {
                    await forwardExtensionList(message.request_id);
                    continue;
                }
                if (message.type === "run_extension_command") {
                    await forwardExtensionRun(message);
                    continue;
                }
                if (message.type === "session_overview") {
                    writeJson(output, {
                        type: "stdio_rejected",
                        line: lineNumber,
                        reason: "session overview is unavailable over stdio",
                    });
                    continue;
                }
                if (message.type === "history_page") {
                    void forwardHistoryPage(message.request_id, message.before);
                    continue;
                }
                if (message.type === "read_image_attachment") {
                    void forwardImageRead(message.request_id, message.attachment_id);
                    continue;
                }
                if (message.type === "read_background_command_count") {
                    void forwardBackgroundCommandCount(message.request_id);
                    continue;
                }
                if (message.type === "withdraw_queued_prompt") {
                    // The check and the send must be one step, or a reconnect can land on an older host in between.
                    const sent = client.sendIfCapable === undefined
                        ? false
                        : await client.sendIfCapable(
                            message,
                            HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED,
                        );
                    if (!sent) {
                        writeJson(output, {
                            type: "stdio_rejected",
                            line: lineNumber,
                            reason: "queued prompt recall needs a host that correlates withdrawal results",
                        });
                    }
                    continue;
                }
                try {
                    if (message.type === "prompt" && "outputSchema" in message) {
                        // An older host drops the schema and would run the prompt without it.
                        const sent = await client.sendIfCapable?.(message, HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA) ?? false;
                        if (!sent) throw new PromptRejectedError("outputSchema needs a newer host");
                    } else {
                        await client.send(message);
                    }
                } catch (error) {
                    if (message.type !== "prompt" || !(error instanceof PromptRejectedError)) throw error;
                    writeJson(output, {
                        type: "prompt_rejected",
                        reason: error.reason,
                        ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
                    });
                }
            }
            if (!stopping) {
                await detach();
            }
        } catch (error) {
            fail(error);
            throw error;
        }
    }

    async function forwardUpdates(): Promise<void> {
        try {
            while (!stopping) {
                writeJson(output, await client.receive(options.signal));
            }
        } catch (error) {
            if (detachRequested || stopping) return;
            fail(error);
            throw error;
        }
    }

    async function forwardBackgroundCommandCount(requestId: string): Promise<void> {
        let count: number | undefined;
        try {
            count = await client.readBackgroundCommandCount();
        } catch {
            // The reply without a count is the failure answer.
        }
        if (stopping) return;
        writeJson(output, {
            type: "background_command_count",
            request_id: requestId,
            ...(count === undefined ? {} : { count }),
        });
    }

    async function forwardHistoryPage(requestId: string, before: string): Promise<void> {
        try {
            const page = await client.requestHistoryPage(before);
            if (!stopping) writeJson(output, { ...page, request_id: requestId });
        } catch (error) {
            if (stopping) return;
            writeJson(output, {
                type: "history_page_failed",
                request_id: requestId,
                reason: error instanceof HistoryPageRequestError ? error.reason : "unavailable",
            });
        }
    }

    async function forwardImageRead(requestId: string, attachmentId: string): Promise<void> {
        try {
            const image = await client.readImageAttachment(attachmentId);
            if (!stopping) writeJson(output, {
                type: "image_attachment",
                request_id: requestId,
                attachment_id: attachmentId,
                media_type: image.mediaType,
                data_base64: image.dataBase64,
            });
        } catch (error) {
            if (stopping) return;
            writeJson(output, {
                type: "image_attachment_read_failed",
                request_id: requestId,
                reason: error instanceof ImageReadRequestError ? error.reason : "unavailable",
            });
        }
    }

    async function forwardExtensionList(requestId: string): Promise<void> {
        try {
            writeJson(output, {
                type: "extension_command_list",
                request_id: requestId,
                commands: await client.listExtensionCommands(),
            });
        } catch (error) {
            forwardExtensionFailure(requestId, error);
        }
    }

    async function forwardExtensionRun(
        message: Extract<AttachedClientMessage, { type: "run_extension_command" }>,
    ): Promise<void> {
        try {
            writeJson(output, {
                type: "extension_command_result",
                request_id: message.request_id,
                result: await client.runExtensionCommand(
                    message.command,
                    message.arguments_text,
                ),
            });
        } catch (error) {
            forwardExtensionFailure(message.request_id, error);
        }
    }

    function forwardExtensionFailure(requestId: string, error: unknown): void {
        if (!(error instanceof ExtensionCommandError)) {
            throw error;
        }
        writeJson(output, {
            type: "extension_command_failed",
            request_id: requestId,
            failure: {
                source: error.source,
                reason: error.reason,
                message: error.message,
            },
        });
    }
}

function parseAttachedLine(line: string): AttachedClientMessage | undefined {
    return parseAttachedClientMessage(line);
}

function rejectionReason(line: string): string {
    try {
        JSON.parse(line);
        return "unknown or invalid attached-client command";
    } catch {
        return "invalid JSON";
    }
}

function writeJson(output: NdjsonOutput, value: unknown): void {
    output.write(`${JSON.stringify(value)}\n`);
}

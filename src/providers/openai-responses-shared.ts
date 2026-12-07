import type { AssistantMessage, ModelRequest } from "../model/types.ts";

export function isReasoningOnlyStop(message: AssistantMessage): boolean {
    return message.stopReason === "stop"
        && message.content.every((block) =>
            block.type === "thinking"
            || (block.type === "text" && block.text.trim().length === 0)
        )
        && message.content.some((block) =>
            block.type === "thinking"
            && (
                block.text.trim().length > 0
                || (block.signature?.length ?? 0) > 0
            )
        );
}

export function snapshotImageInputs(request: ModelRequest): ModelRequest {
    return {
        ...request,
        messages: request.messages.map((message) => message.role !== "user"
            ? message
            : {
                ...message,
                content: message.content.map((block) => {
                    if (block.type === "text") return block;
                    if (block.type === "image_attachment") {
                        throw new Error("Image attachment was not hydrated");
                    }
                    return { ...block, data: new Uint8Array(block.data) };
                }),
            }),
    };
}

export function hasErrorCode(value: unknown): boolean {
    return value instanceof Error
        && typeof (value as { code?: unknown }).code === "string";
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
        throw signal.reason ?? new Error("Model request aborted");
    }
}

export function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}

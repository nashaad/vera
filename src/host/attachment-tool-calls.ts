import { randomUUID } from "node:crypto";
import type { AttachmentTools } from "./resident-agent.ts";
import type { ClientToolCall, ClientToolReply, ClientToolResult } from "./client-tool-wire.ts";
import type { RegisteredToolDefinition, ToolOutput } from "../tools/types.ts";

const unavailable = { output: "The submitting client is unavailable.", isError: true };

export class AttachmentToolCalls implements AttachmentTools {
    private readonly pending = new Map<string, (result: ClientToolResult) => void>();
    private closed = false;

    constructor(
        readonly definitions: readonly RegisteredToolDefinition[],
        private readonly send: (call: ClientToolCall) => Promise<void>,
    ) {}

    async run(name: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<ToolOutput> {
        if (signal.aborted || this.closed || this.pending.size >= 8) return { kind: "output", ...unavailable };
        const id = randomUUID();
        return new Promise((resolve) => {
            const cancel = () => finish(unavailable);
            const timer = setTimeout(cancel, 8000);
            const finish = (result: ClientToolResult) => {
                clearTimeout(timer);
                signal.removeEventListener("abort", cancel);
                this.pending.delete(id);
                resolve({ kind: "output", output: result.output, isError: result.isError });
            };
            this.pending.set(id, finish);
            signal.addEventListener("abort", cancel, { once: true });
            void this.send({ type: "client_tool_call", request_id: id, name, input }).catch(cancel);
        });
    }

    receive(reply: ClientToolReply): void {
        this.pending.get(reply.request_id)?.(reply);
    }

    close(): void {
        this.closed = true;
        for (const finish of this.pending.values()) finish(unavailable);
    }
}

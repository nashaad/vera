import type { OutputSchema } from "./output-schema.ts";

const MAX_PENDING_PROMPTS = 1_024;
const MAX_JOINED_REQUESTS = 1_024;

interface PromptPart {
    readonly text: string;
    readonly forwarded: boolean;
}

interface PendingPrompt {
    readonly requestId: string | undefined;
    readonly outputSchema: OutputSchema | undefined;
    readonly parts: PromptPart[];
}

interface OpenTurn {
    requestId: string | undefined;
    outputSchema: OutputSchema | undefined;
    readonly joined: string[];
}

export interface TurnRequestIds {
    readonly requestId?: string;
    readonly joinedRequestIds?: readonly string[];
}

export interface SubmittedPrompt {
    readonly content: string;
    readonly forwarded?: string;
    readonly requestId?: string;
    readonly outputSchema?: OutputSchema;
}

/**
 * Matches prompts the host handed to the engine with the turns they start. A prompt that carries
 * both a forwarded message and its own text starts two turn entries, the forwarded one first.
 * Each entry claims one part of a pending prompt, and forwarded parts match forwarded updates only.
 */
export class PromptRequestIds {
    private pending: PendingPrompt[] = [];
    private turn: OpenTurn | undefined;

    recordPrompt(prompt: SubmittedPrompt): void {
        const parts: PromptPart[] = [];
        if (prompt.forwarded !== undefined) parts.push({ text: prompt.forwarded, forwarded: true });
        if (prompt.content.length > 0 || prompt.forwarded === undefined) {
            parts.push({ text: prompt.content, forwarded: false });
        }
        this.pending.push({ requestId: prompt.requestId, outputSchema: prompt.outputSchema, parts });
        if (this.pending.length > MAX_PENDING_PROMPTS) this.pending.shift();
    }

    rejectPrompt(requestId: string): void {
        this.removeLast(requestId);
    }

    withdrawPrompt(requestId: string): void {
        this.removeLast(requestId);
    }

    /** The engine could not save a queued prompt, so it never gets an admission or a request ID. */
    saveFailed(): void {
        const index = this.pending.findLastIndex((prompt) => prompt.requestId === undefined);
        if (index >= 0) this.pending.splice(index, 1);
    }

    userPrompt(text: string, forwarded: boolean): void {
        const claimed = this.claim(text, forwarded);
        if (claimed === undefined && forwarded) return;
        if (this.turn === undefined) {
            this.turn = { requestId: claimed?.requestId, outputSchema: claimed?.outputSchema, joined: [] };
            return;
        }
        this.turn.outputSchema = claimed?.outputSchema ?? this.turn.outputSchema;
        const requestId = claimed?.requestId;
        if (requestId === undefined || requestId === this.turn.requestId || this.turn.joined.includes(requestId)) return;
        this.turn.joined.push(requestId);
        if (this.turn.joined.length > MAX_JOINED_REQUESTS) this.turn.joined.shift();
    }

    deliveryTurnStarted(): void {
        this.turn ??= { requestId: undefined, outputSchema: undefined, joined: [] };
    }

    /** The schema for the turn `finishTurn` is about to close: the latest one its prompts carried. */
    get outputSchema(): OutputSchema | undefined {
        return this.turn === undefined ? this.pending[0]?.outputSchema : this.turn.outputSchema;
    }

    finishTurn(): TurnRequestIds {
        if (this.turn === undefined) {
            // A turn that announced no start is taken to be the earliest prompt still waiting.
            const requestId = this.pending.shift()?.requestId;
            return requestId === undefined ? {} : { requestId };
        }
        const { requestId, joined } = this.turn;
        this.turn = undefined;
        return {
            ...(requestId === undefined ? {} : { requestId }),
            ...(joined.length === 0 ? {} : { joinedRequestIds: [...joined] }),
        };
    }

    clearPending(): void {
        this.pending = [];
    }

    reset(): void {
        this.pending = [];
        this.turn = undefined;
    }

    private removeLast(requestId: string): void {
        const index = this.pending.findLastIndex((prompt) => prompt.requestId === requestId);
        if (index >= 0) this.pending.splice(index, 1);
    }

    private claim(text: string, forwarded: boolean): PendingPrompt | undefined {
        for (let index = 0; index < this.pending.length; index += 1) {
            const prompt = this.pending[index]!;
            const partIndex = prompt.parts.findIndex((part) => part.text === text && part.forwarded === forwarded);
            if (partIndex < 0) continue;
            prompt.parts.splice(partIndex, 1);
            if (prompt.parts.length === 0) this.pending.splice(index, 1);
            return prompt;
        }
        return undefined;
    }
}

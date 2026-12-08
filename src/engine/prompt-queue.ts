import type { ForwardedPrompt } from "../model/forwarded-source.ts";

export interface PromptQueueItem {
    readonly content: string;
    readonly attachmentIds?: readonly string[];
    readonly forwarded?: ForwardedPrompt;
    readonly sourceAgentId?: string;
    readonly state: "held" | "released";
}

export interface PromptQueueState {
    readonly prompts: readonly PromptQueueItem[];
    readonly draining: boolean;
}

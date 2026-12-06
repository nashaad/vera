export interface PromptQueueItem {
    readonly content: string;
    readonly attachmentIds?: readonly string[];
    readonly forwarded?: {
        readonly content: string;
        readonly from: string;
    };
    readonly sourceAgentId?: string;
    readonly state: "held" | "released";
}

export interface PromptQueueState {
    readonly prompts: readonly PromptQueueItem[];
    readonly draining: boolean;
}

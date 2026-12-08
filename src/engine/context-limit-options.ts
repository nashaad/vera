// The values every client offers for the global context limit. `tokens: null` is Auto.

export interface ContextLimitChoice {
    readonly tokens: number | null;
    readonly label: string;
    readonly description: string;
}

export const CONTEXT_LIMIT_CHOICES: readonly ContextLimitChoice[] = [
    { tokens: null, label: "Auto", description: "use each model's maximum" },
    { tokens: 8192, label: "8k", description: "compacts within a few turns" },
    { tokens: 16384, label: "16k", description: "compacts within a short session" },
    { tokens: 32768, label: "32k", description: "compacts after real work" },
    { tokens: 65536, label: "64k", description: "the smallest window a model is happy in" },
    { tokens: 131072, label: "128k", description: "smaller, more frequent summaries" },
    { tokens: 204800, label: "200k", description: "balanced context ceiling" },
    { tokens: 262144, label: "256k", description: "extended context" },
    { tokens: 524288, label: "512k", description: "large context" },
];

export function formatContextLimit(tokens: number): string {
    return tokens % 1_048_576 === 0
        ? `${tokens / 1_048_576}m`
        : `${Math.round(tokens / 1_024)}k`;
}

export type SourceCategory = "agents" | "skills" | "instructions" | "memory" | "extensions" | "plugins";

export interface CustomizationSource {
    readonly id: string;
    readonly category: SourceCategory;
    readonly name: string;
    readonly description: string;
    readonly scope: string;
    readonly path?: string;
    readonly content: string;
    readonly editable: boolean;
    readonly contextIds: readonly string[];
    readonly status?: string;
    readonly plugin?: string;
    // What a plugin says it does, or what it holds when it does not say.
    readonly about?: string;
    // The parts a plugin holds, counted: "1 skill, 1 connection".
    readonly contents?: string;
}

export interface CustomizationCatalog {
    readonly sources: readonly CustomizationSource[];
    readonly warnings: readonly string[];
}

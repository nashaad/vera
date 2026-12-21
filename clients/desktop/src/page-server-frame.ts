const FRAME_GENERATION_LIMIT = 512;

export class FrameGenerations {
    private next = 0;
    private readonly values = new Map<string, { readonly generation: number; readonly documentGeneration: number }>();

    changed(identity: string, sameDocument: boolean): void {
        const previous = this.values.get(identity);
        this.record(identity, sameDocument ? previous?.documentGeneration : undefined);
    }

    current(identity: string): { readonly generation: number; readonly documentGeneration: number } {
        return this.values.get(identity) ?? this.record(identity);
    }

    private record(identity: string, documentGeneration?: number): { readonly generation: number; readonly documentGeneration: number } {
        this.values.delete(identity);
        const generation = ++this.next;
        const current = { generation, documentGeneration: documentGeneration ?? generation };
        this.values.set(identity, current);
        if (this.values.size > FRAME_GENERATION_LIMIT) this.values.delete(this.values.keys().next().value!);
        return current;
    }
}

export function isPageServerFrameName(value: unknown): value is string {
    return typeof value === "string" && value.startsWith("pane-context-") && value.length > "pane-context-".length && value.length <= 256;
}

export function isPageServerFrameUrl(url: unknown, pageServerUrl: unknown, pagePath: unknown): boolean {
    if (typeof url !== "string" || typeof pageServerUrl !== "string" || typeof pagePath !== "string") return false;
    if (pagePath !== "/usage" && pagePath !== "/runs" && !/^\/x\/[^/]+\/[^/]+$/.test(pagePath)) return false;
    try {
        const candidate = new URL(url);
        const pageServer = new URL(pageServerUrl);
        return (pageServer.protocol === "http:" || pageServer.protocol === "https:")
            && candidate.origin === pageServer.origin && candidate.pathname === pagePath;
    } catch {
        return false;
    }
}

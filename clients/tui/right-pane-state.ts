import { basename } from "node:path";

export const MAX_RIGHT_PANE_TABS = 32;

export interface TuiRightPaneChatMetadata {
    readonly owner: string;
    readonly attachmentLifetime: "durable" | "ephemeral";
    readonly mention?: string;
    readonly statusLabel?: string;
}

export interface TuiRightPaneChat extends TuiRightPaneChatMetadata {
    readonly kind: "chat";
    readonly id: string;
    readonly agentId: string;
    title: string;
    scrollTop: number | undefined;
    unavailable?: string;
    restoring?: boolean;
}

export interface TuiRightPaneDocument {
    readonly kind: "document";
    readonly id: string;
    readonly path: string;
    readonly title: string;
    scrollTop: number | undefined;
    unavailable?: string;
}

export interface TuiRightPaneImage {
    readonly kind: "image";
    readonly id: string;
    readonly path: string;
    readonly title: string;
    scrollTop: number | undefined;
    unavailable?: string;
}

export type TuiRightPaneTab = TuiRightPaneChat | TuiRightPaneDocument | TuiRightPaneImage;

export class TuiRightPaneState {
    private readonly items: TuiRightPaneTab[] = [];
    selectedId: string | undefined;
    generation = 0;
    documentFocused = false;

    get tabs(): readonly TuiRightPaneTab[] { return this.items; }
    get selected(): TuiRightPaneTab | undefined {
        return this.items.find((tab) => tab.id === this.selectedId);
    }

    openChat(
        agentId: string,
        title: string,
        metadata: TuiRightPaneChatMetadata = {
            owner: "vera.tui.agent-attachments",
            attachmentLifetime: "durable",
        },
    ): TuiRightPaneChat {
        const id = `chat:${agentId}`;
        if (title === agentId && metadata.owner === "vera.tui.agent-attachments") title = "Side chat";
        const previous = this.items.find((tab) => tab.id === id);
        if (previous?.kind === "chat") {
            previous.title = title;
            this.select(id);
            return previous;
        }
        const tab: TuiRightPaneChat = {
            kind: "chat", id, agentId, title, ...metadata, scrollTop: undefined,
        };
        this.add(tab);
        return tab;
    }

    openDocument(path: string): TuiRightPaneDocument {
        const id = `document:${path}`;
        const previous = this.items.find((tab) => tab.id === id);
        if (previous?.kind === "document") {
            this.select(id);
            return previous;
        }
        const tab: TuiRightPaneDocument = {
            kind: "document", id, path, title: basename(path), scrollTop: undefined,
        };
        this.add(tab);
        return tab;
    }

    openImage(path: string): TuiRightPaneImage {
        const id = `image:${path}`;
        const previous = this.items.find((tab) => tab.id === id);
        if (previous?.kind === "image") {
            this.select(id);
            return previous;
        }
        const tab: TuiRightPaneImage = {
            kind: "image", id, path, title: basename(path), scrollTop: undefined,
        };
        this.add(tab);
        return tab;
    }

    select(id: string): boolean {
        if (!this.items.some((tab) => tab.id === id)) return false;
        this.selectedId = id;
        this.generation += 1;
        this.documentFocused = false;
        return true;
    }

    cycle(direction: -1 | 1): TuiRightPaneTab | undefined {
        if (this.items.length === 0) return undefined;
        const current = this.items.findIndex((tab) => tab.id === this.selectedId);
        const index = (current + direction + this.items.length) % this.items.length;
        const tab = this.items[index]!;
        this.select(tab.id);
        return tab;
    }

    remove(id: string): TuiRightPaneTab | undefined {
        const index = this.items.findIndex((tab) => tab.id === id);
        if (index < 0) return undefined;
        const [tab] = this.items.splice(index, 1);
        if (this.selectedId === id) {
            this.selectedId = this.items[Math.min(index, this.items.length - 1)]?.id;
            this.generation += 1;
            this.documentFocused = false;
        }
        return tab;
    }

    clear(): void {
        this.items.length = 0;
        this.selectedId = undefined;
        this.documentFocused = false;
        this.generation += 1;
    }

    private add(tab: TuiRightPaneTab): void {
        if (this.items.length >= MAX_RIGHT_PANE_TABS) {
            throw new Error(`Right pane limit of ${MAX_RIGHT_PANE_TABS} tabs reached`);
        }
        this.items.push(tab);
        this.select(tab.id);
    }
}

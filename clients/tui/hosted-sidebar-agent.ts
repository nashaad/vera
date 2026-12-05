import type { AgentUpdate } from "../../src/engine/protocol.ts";
import type { IdentifiedTuiAgentClient } from "./agent-client.ts";
import { TuiAgentPane } from "./agent-pane.ts";
import type { TuiNoticeRenderer } from "./extension-notice.ts";

export type TuiAgentAttachmentLifetime = "ephemeral" | "durable";
export const MAX_HOSTED_SIDEBAR_ATTACHMENTS = 32;

type SidebarPane = TuiAgentPane<IdentifiedTuiAgentClient>;

export interface TuiHostedSidebarBlock {
    readonly label: string;
    readonly text: string;
    readonly speaker?: string;
}

export const MAX_SIDEBAR_BLOCKS = 256;
export const MAX_SIDEBAR_BLOCK_CHARS = 262_144;

export interface TuiHostedSidebarAttachment {
    readonly owner: string;
    readonly pane: SidebarPane;
    readonly attachmentLifetime: TuiAgentAttachmentLifetime;
    readonly initialApprovalMode: string | undefined;
    readonly mention: string;
    readonly modeLabel: string | undefined;
}

export interface TuiHostedSidebarAgentOptions {
    onUpdate(update: AgentUpdate, pane: SidebarPane): void;
    onShow?(client: IdentifiedTuiAgentClient, target: string, confirm?: (opened: boolean) => void): void;
    onTitle?(client: IdentifiedTuiAgentClient, title: string | undefined): void;
    onFailure(error: Error, pane: SidebarPane): void;
    renderNotice?: TuiNoticeRenderer;
}

export interface TuiHostedSidebarAdoption {
    readonly extensionId: string;
    readonly client: IdentifiedTuiAgentClient;
    readonly replaceOwner?: boolean;
    readonly mention?: string;
    readonly attachmentLifetime?: TuiAgentAttachmentLifetime;
    readonly initialApprovalMode?: string;
    readonly statusLabel?: string;
    readonly signal?: AbortSignal;
    readonly select?: boolean;
    readonly activate?: (pane: SidebarPane, previousModeLabel: string | undefined) => void;
}

export class TuiHostedSidebarAgent {
    owner: string | undefined;
    pane: SidebarPane | undefined;
    attachmentLifetime: TuiAgentAttachmentLifetime = "durable";
    initialApprovalMode: string | undefined;
    mention: string | undefined;
    modeLabel: string | undefined;
    private readonly held = new Map<string, TuiHostedSidebarAttachment>();
    private readonly activity = new Map<string, string>();
    private readonly content = new Map<string, { cleared: boolean; blocks: TuiHostedSidebarBlock[] }>();
    private adoptionTail: Promise<void> = Promise.resolve();
    private revision = 0;
    private releaseRevision = 0;
    private readonly pendingClients = new Map<IdentifiedTuiAgentClient, boolean>();
    private readonly closedClients = new WeakSet<IdentifiedTuiAgentClient>();

    constructor(private readonly options: TuiHostedSidebarAgentOptions) {}

    get attachments(): readonly TuiHostedSidebarAttachment[] {
        return [...this.held.values()];
    }

    claim(extensionId: string): void {
        if (this.owner !== undefined && this.owner !== extensionId) {
            throw new Error(`${this.owner} is using the sidebar`);
        }
        this.owner = extensionId;
    }

    requireOwner(extensionId: string): void {
        if (this.owner !== extensionId) {
            throw new Error(`${extensionId} does not own the sidebar`);
        }
    }

    target(extensionId: string): TuiHostedSidebarAttachment | undefined {
        const id = this.activity.get(extensionId);
        return id === undefined ? undefined : this.held.get(id);
    }

    appendContent(agentId: string, block: TuiHostedSidebarBlock): void {
        if (!this.held.has(agentId)) throw new Error(`Sidebar agent ${agentId} is not attached`);
        const pending = this.content.get(agentId) ?? { cleared: false, blocks: [] };
        const blocks = pending.blocks;
        const size = (item: TuiHostedSidebarBlock): number => item.label.length + item.text.length + (item.speaker?.length ?? 0);
        const total = blocks.reduce((sum, item) => sum + size(item), 0) + size(block);
        if (blocks.length >= MAX_SIDEBAR_BLOCKS || total > MAX_SIDEBAR_BLOCK_CHARS) {
            throw new Error("Sidebar content limit reached");
        }
        blocks.push(block);
        this.content.set(agentId, pending);
    }

    clearContent(agentId: string): void {
        if (!this.held.has(agentId)) throw new Error(`Sidebar agent ${agentId} is not attached`);
        this.content.set(agentId, { cleared: true, blocks: [] });
    }

    readContent(agentId: string): { readonly cleared: boolean; readonly blocks: readonly TuiHostedSidebarBlock[] } | undefined {
        return this.content.get(agentId);
    }

    takeContent(agentId: string): { readonly cleared: boolean; readonly blocks: readonly TuiHostedSidebarBlock[] } | undefined {
        const pending = this.content.get(agentId);
        this.content.delete(agentId);
        return pending;
    }

    async adopt(request: TuiHostedSidebarAdoption): Promise<string | undefined> {
        if (request.signal?.aborted) {
            this.closeClient(request.client);
            throw request.signal.reason;
        }
        if (this.pendingClients.has(request.client)) {
            throw new Error("Sidebar client adoption is already pending");
        }
        const background = request.select === false;
        if (!background) {
            for (const [pending, isBackground] of this.pendingClients) {
                if (!isBackground) this.closeClient(pending);
            }
            this.revision += 1;
        }
        this.pendingClients.set(request.client, background);
        const revision = this.revision;
        const releaseRevision = this.releaseRevision;
        const abort = (): void => this.closeClient(request.client);
        request.signal?.addEventListener("abort", abort, { once: true });
        const result = this.adoptionTail.then(() => this.adoptCurrent(request, revision, releaseRevision));
        this.adoptionTail = result.then(() => undefined, () => undefined);
        return result.finally(() => {
            request.signal?.removeEventListener("abort", abort);
            this.pendingClients.delete(request.client);
        });
    }

    private adoptCurrent(request: TuiHostedSidebarAdoption, revision: number, releaseRevision: number): string | undefined {
        if (releaseRevision !== this.releaseRevision || (request.select !== false && revision !== this.revision)) {
            this.closeClient(request.client);
            throw new Error("Sidebar agent adoption was superseded");
        }
        if (request.signal?.aborted) {
            this.closeClient(request.client);
            throw request.signal.reason;
        }
        const existing = this.held.get(request.client.agentId);
        if (existing !== undefined && existing.owner !== request.extensionId) {
            this.closeClient(request.client);
            throw new Error(`${existing.owner} owns this sidebar agent`);
        }
        if (request.replaceOwner !== true && this.pane === undefined
            && this.owner !== undefined && this.owner !== request.extensionId) {
            this.closeClient(request.client);
            throw new Error(`${this.owner} is using the sidebar`);
        }
        if (existing === undefined && this.held.size >= MAX_HOSTED_SIDEBAR_ATTACHMENTS) {
            this.closeClient(request.client);
            throw new Error(`Sidebar attachment limit of ${MAX_HOSTED_SIDEBAR_ATTACHMENTS} reached`);
        }
        const previous = this.pane === undefined ? undefined : this.held.get(this.pane.agentId);
        const previousOwner = this.owner;
        const previousModeLabel = this.modeLabel;
        const previousLifetime = this.attachmentLifetime;
        const previousApproval = this.initialApprovalMode;
        const attachment: TuiHostedSidebarAttachment = existing ?? {
            owner: request.extensionId,
            pane: new TuiAgentPane({
                client: request.client,
                onUpdate: this.options.onUpdate,
                onShow: this.options.onShow,
                onTitle: this.options.onTitle,
                onFailure: this.options.onFailure,
                renderNotice: this.options.renderNotice,
            }),
            attachmentLifetime: request.attachmentLifetime ?? "durable",
            initialApprovalMode: request.initialApprovalMode ?? this.initialApprovalMode,
            mention: request.mention ?? request.client.agentId,
            modeLabel: request.statusLabel,
        };
        if (existing !== undefined && existing.pane.client !== request.client) {
            this.closeClient(request.client);
        }
        this.held.set(attachment.pane.agentId, attachment);
        if (request.select !== false) {
            this.applySelection(attachment);
        } else if (!this.activity.has(attachment.owner)) {
            this.activity.set(attachment.owner, attachment.pane.agentId);
        }
        try {
            request.activate?.(attachment.pane, previousModeLabel);
        } catch (error) {
            if (existing === undefined) {
                this.held.delete(attachment.pane.agentId);
                this.forgetAttachment(attachment.pane.agentId);
            }
            if (this.pane === attachment.pane) {
                if (previous !== undefined) this.applySelection(previous);
                else {
                    this.clearSelection();
                    this.owner = previousOwner;
                    this.attachmentLifetime = previousLifetime;
                    this.initialApprovalMode = previousApproval;
                }
            }
            if (existing === undefined) this.closeClient(request.client);
            throw error;
        }
        return previousModeLabel;
    }

    select(agentId: string, extensionId?: string): SidebarPane {
        const attachment = this.held.get(agentId);
        if (attachment === undefined) throw new Error(`Sidebar agent ${agentId} is not attached`);
        if (extensionId !== undefined && attachment.owner !== extensionId) {
            throw new Error(`${extensionId} does not own the sidebar agent`);
        }
        this.applySelection(attachment);
        return attachment.pane;
    }

    start(): void {
        this.pane?.start();
    }

    release(extensionId?: string): SidebarPane | undefined {
        if (extensionId !== undefined) this.requireOwner(extensionId);
        const attached = this.pane;
        if (attached !== undefined) {
            this.held.delete(attached.agentId);
            this.forgetAttachment(attached.agentId);
        }
        this.clearSelection();
        return attached;
    }

    releaseById(agentId: string, extensionId?: string): SidebarPane | undefined {
        const attachment = this.held.get(agentId);
        if (attachment === undefined) return undefined;
        if (extensionId !== undefined && attachment.owner !== extensionId) {
            throw new Error(`${extensionId} does not own the sidebar agent`);
        }
        this.held.delete(agentId);
        this.forgetAttachment(agentId);
        if (this.pane === attachment.pane) this.clearSelection();
        return attachment.pane;
    }

    releaseAll(extensionId?: string): SidebarPane[] {
        if (extensionId !== undefined) {
            this.requireOwner(extensionId);
            if ([...this.held.values()].some((item) => item.owner !== extensionId)) {
                throw new Error(`${extensionId} does not own every sidebar agent`);
            }
        }
        this.invalidatePending();
        const panes = [...this.held.values()].map((item) => item.pane);
        this.held.clear();
        this.activity.clear();
        this.content.clear();
        this.clearSelection();
        return panes;
    }

    private forgetAttachment(agentId: string): void {
        this.content.delete(agentId);
        for (const [owner, activeId] of this.activity) {
            if (activeId !== agentId) continue;
            const fallback = [...this.held.values()].filter((item) => item.owner === owner).at(-1);
            if (fallback === undefined) this.activity.delete(owner);
            else this.activity.set(owner, fallback.pane.agentId);
        }
    }

    private applySelection(attachment: TuiHostedSidebarAttachment): void {
        this.activity.set(attachment.owner, attachment.pane.agentId);
        this.held.delete(attachment.pane.agentId);
        this.held.set(attachment.pane.agentId, attachment);
        this.owner = attachment.owner;
        this.pane = attachment.pane;
        this.attachmentLifetime = attachment.attachmentLifetime;
        this.initialApprovalMode = attachment.initialApprovalMode;
        this.mention = attachment.mention;
        this.modeLabel = attachment.modeLabel;
    }

    private clearSelection(): void {
        this.owner = undefined;
        this.pane = undefined;
        this.mention = undefined;
        this.modeLabel = undefined;
        this.attachmentLifetime = "durable";
        this.initialApprovalMode = undefined;
    }

    private invalidatePending(): void {
        this.revision += 1;
        this.releaseRevision += 1;
        for (const pending of this.pendingClients.keys()) this.closeClient(pending);
        this.pendingClients.clear();
    }

    private closeClient(client: IdentifiedTuiAgentClient): void {
        if ([...this.held.values()].some((item) => item.pane.client === client)) return;
        if (this.closedClients.has(client)) return;
        this.closedClients.add(client);
        client.close();
    }
}

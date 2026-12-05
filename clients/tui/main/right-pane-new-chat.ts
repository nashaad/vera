import type { IdentifiedTuiAgentClient, TuiAgentClient } from "../agent-client.ts";
import { MAX_HOSTED_SIDEBAR_ATTACHMENTS } from "../hosted-sidebar-agent.ts";
import { MAX_RIGHT_PANE_TABS } from "../right-pane-state.ts";
import type { TuiAgentPane } from "../agent-pane.ts";
import type { TuiRuntime } from "./runtime.ts";
import { HOST_CAPABILITY_AGENT_BRANCH_COMPACTION_BARRIERS, HOST_CAPABILITY_AGENT_BRANCH_INITIAL_MESSAGES, HOST_CAPABILITY_AGENT_BRANCH_OPTIONS, HOST_CAPABILITY_AGENT_CONTEXT_SYNC } from "../../../src/host/capabilities.ts";
import { INCLUDED_SIDEBAR_CHAT, includedSidebarBranchOptions } from "../../../src/extensions/included-sidebar-chat.ts";

const OWNER = INCLUDED_SIDEBAR_CHAT.owner;
const pending = new WeakMap<TuiRuntime, number>();

export type NewSideChatResult =
    | { readonly outcome: "opened"; readonly agentId: string }
    | { readonly outcome: "failed"; readonly message: string };

export interface NewSideChatHooks {
    activate(pane: TuiAgentPane<IdentifiedTuiAgentClient>): void;
    present(agentId: string): void;
}

async function detach(client: TuiAgentClient): Promise<void> {
    await client.detach().catch(() => client.close());
}

export async function newRightPaneChat(rt: TuiRuntime, hooks: NewSideChatHooks): Promise<NewSideChatResult> {
    const source = rt.client;
    const generation = rt.clientGeneration;
    const current = (): boolean => !rt.shuttingDown && rt.client === source && rt.clientGeneration === generation;
    const count = pending.get(rt) ?? 0;
    if (!current() || source.agentId === undefined || source.agentId.length === 0 || source.home) {
        return { outcome: "failed", message: "Open a conversation before creating a side chat." };
    }
    if (rt.dependencies.branchAgent === undefined) {
        return { outcome: "failed", message: "This connection cannot create a BTW chat. Reconnect and try again." };
    }
    const capabilities = [HOST_CAPABILITY_AGENT_BRANCH_OPTIONS, HOST_CAPABILITY_AGENT_BRANCH_INITIAL_MESSAGES, HOST_CAPABILITY_AGENT_BRANCH_COMPACTION_BARRIERS, HOST_CAPABILITY_AGENT_CONTEXT_SYNC];
    if (capabilities.some((capability) => !source.supportsHostCapability?.(capability))) {
        return { outcome: "failed", message: "This host cannot create a synchronized BTW chat. Reconnect to an up-to-date host." };
    }
    if (rt.rightPane.tabs.length + count >= MAX_RIGHT_PANE_TABS
        || rt.hostedSidebar.attachments.length + count >= MAX_HOSTED_SIDEBAR_ATTACHMENTS) {
        return { outcome: "failed", message: "The right pane is full. Close a tab before creating a side chat." };
    }
    pending.set(rt, count + 1);
    let next: TuiAgentClient | undefined;
    let adopted = false;
    let agentId: string | undefined;
    try {
        const options = includedSidebarBranchOptions();
        next = await rt.dependencies.branchAgent(source.agentId, options.approvalMode, options.lifetime, options.initialMessages, options.hideInheritedMessages);
        agentId = next.agentId;
        if (!current()) {
            await detach(next);
            return { outcome: "failed", message: `The conversation changed while creating a side chat${agentId ? ` (${agentId})` : ""}. Check your conversations before creating another.` };
        }
        if (agentId === undefined || agentId.length === 0) {
            await detach(next);
            return { outcome: "failed", message: "The side chat has no identity. Check your conversations before creating another." };
        }
        const client = next as IdentifiedTuiAgentClient;
        if (rt.rightPane.tabs.length >= MAX_RIGHT_PANE_TABS || rt.hostedSidebar.attachments.length >= MAX_HOSTED_SIDEBAR_ATTACHMENTS) {
            await detach(client);
            return { outcome: "failed", message: `Side chat ${agentId} was created, but the right pane is full. Close a tab and open it from your conversations.` };
        }
        await rt.hostedSidebar.adopt({
            extensionId: OWNER,
            client,
            replaceOwner: true,
            attachmentLifetime: options.lifetime,
            initialApprovalMode: options.approvalMode,
            mention: INCLUDED_SIDEBAR_CHAT.mention,
            statusLabel: INCLUDED_SIDEBAR_CHAT.modeLabel,
            select: false,
            activate(pane) {
                if (!current()) throw new Error("The conversation changed");
                if (pane.client !== client) throw new Error("The new side chat is already attached");
                hooks.activate(pane);
            },
        });
        adopted = true;
        if (!current()) {
            const held = rt.hostedSidebar.attachments.find((item) => item.pane.client === client);
            if (held !== undefined) {
                const released = rt.hostedSidebar.releaseById(agentId, OWNER);
                if (released !== undefined) await detach(released.client);
            }
            return { outcome: "failed", message: `The conversation changed. Side chat ${agentId} was created; open it from your conversations.` };
        }
        hooks.present(agentId);
        return { outcome: "opened", agentId };
    } catch (error) {
        if (adopted && agentId !== undefined && next !== undefined) {
            const held = rt.hostedSidebar.attachments.find((item) => item.pane.client === next);
            if (held !== undefined) {
                const released = rt.hostedSidebar.releaseById(agentId, OWNER);
                if (released !== undefined) await detach(released.client);
            }
        }
        const detail = error instanceof Error ? error.message : String(error);
        return { outcome: "failed", message: agentId
            ? `Side chat ${agentId} was created but could not be opened: ${detail}. Open it from your conversations.`
            : `Could not confirm whether the side chat was created: ${detail}. Check your conversations before creating another.` };
    } finally {
        const remaining = (pending.get(rt) ?? 1) - 1;
        if (remaining === 0) pending.delete(rt);
        else pending.set(rt, remaining);
    }
}

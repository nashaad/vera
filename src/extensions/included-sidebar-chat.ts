import { SIDEKICK_EXTENSION_ID, SIDEKICK_MENTION, sidekickHostBranchOptions } from "../sidekick/branch.ts";

export const INCLUDED_SIDEBAR_CHAT = {
    owner: SIDEKICK_EXTENSION_ID,
    mention: SIDEKICK_MENTION,
    command: "btw",
    modeLabel: "btw",
    emptyTitle: "BTW",
    attachmentLifetime: "durable",
} as const;

export interface IncludedSidebarChatMetadata {
    readonly owner: string;
    readonly mention?: string;
    readonly statusLabel?: string;
    readonly attachmentLifetime: "ephemeral" | "durable";
}

export function isIncludedSidebarChat(metadata: IncludedSidebarChatMetadata): boolean {
    return metadata.owner === INCLUDED_SIDEBAR_CHAT.owner
        && metadata.mention === INCLUDED_SIDEBAR_CHAT.mention
        && metadata.statusLabel === INCLUDED_SIDEBAR_CHAT.modeLabel
        && metadata.attachmentLifetime === INCLUDED_SIDEBAR_CHAT.attachmentLifetime;
}

export function includedSidebarBranchOptions() {
    return { ...sidekickHostBranchOptions(), lifetime: INCLUDED_SIDEBAR_CHAT.attachmentLifetime };
}

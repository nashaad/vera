import type { NewChatModel } from "../composer/newChatModel.ts";
import type { ModelEntry } from "../models/settings.ts";
import type { Route } from "../pages/routes.ts";
import { sessionForPlacement, type ActiveSession, type RightSessionPlacement } from "../session/activeSession.ts";

export type AddToChatTarget =
    | { readonly kind: "session"; readonly session: ActiveSession }
    | { readonly kind: "new-chat"; readonly newChat: NewChatModel }
    | { readonly kind: "none" };

// A session counts only where it is shown, and a New Chat only on its own page.
export function addToChatTarget(
    route: Route,
    session: ActiveSession | undefined,
    newChat: NewChatModel | undefined,
    rightPane?: RightSessionPlacement,
): AddToChatTarget {
    const placed = sessionForPlacement(route, session, rightPane);
    if (placed !== undefined) return { kind: "session", session: placed };
    if (route.kind === "home" && newChat?.route.kind === "home" && newChat.route.folder === route.folder) return { kind: "new-chat", newChat };
    return { kind: "none" };
}

function newChatUses(target: AddToChatTarget, entry: ModelEntry): boolean {
    if (target.kind !== "new-chat" || target.newChat.choice === undefined) return false;
    const choice = target.newChat.choice;
    return choice.model === entry.model && (choice.provider === undefined || choice.provider === entry.provider);
}

// Read from the target on every render, so a status cannot outlive the page that showed it.
export function addToChatStatus(target: AddToChatTarget, entry: ModelEntry | undefined, providerName: (provider: string) => string, compact: boolean): string {
    if (entry === undefined) return "Not on your providers";
    if (target.kind === "session") return compact ? "In this chat" : `You have this via ${providerName(entry.provider)}`;
    if (target.kind === "new-chat") {
        if (newChatUses(target, entry)) return compact ? "In New Chat" : `New Chat will use ${entry.label}`;
        return `Via ${providerName(entry.provider)}`;
    }
    return compact ? "No chat open" : "Open a chat to add this model";
}

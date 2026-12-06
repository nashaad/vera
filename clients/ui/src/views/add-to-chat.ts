import type { NewChatModel } from "../composer/newChatModel.ts";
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

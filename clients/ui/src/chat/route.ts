import type { SessionRoute } from "../pages/routes.ts";
import type { ChatEntry } from "./store.ts";

export function sessionRouteOf(entry: ChatEntry): SessionRoute {
    return {
        kind: "session",
        agentId: entry.agentId,
        title: entry.title,
        ...(entry.folder === undefined ? {} : { workspace: entry.folder }),
        ...(entry.chat ? { chat: true } : {}),
    };
}

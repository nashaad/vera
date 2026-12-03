import { showToast } from "../overlays/toasts.ts";
import { activeSession } from "../session/activeSession.ts";
import { openBackgroundTasks } from "../session/backgroundTasksPanel.ts";
import { requestCompaction } from "../session/compact.ts";
import { conversationText } from "../session/conversationText.ts";
import { offerDraft } from "../session/drafts.ts";
import { quoteReply } from "../session/quote.ts";
import { openSessionSheet } from "../session/sessionSheets.ts";
import type { CommandRegistry } from "./registry.ts";

export const SESSION_COMMANDS = {
    rewind: "session.rewind",
    compact: "session.compact",
    subagents: "session.subagents",
    tasks: "session.tasks",
    copy: "session.copyConversation",
    quote: "session.quote",
    rename: "session.rename",
    clone: "session.clone",
    close: "session.close",
    parent: "session.parent",
} as const;

// Apart from the window-wide background tasks panel, these do nothing while no session page is open.
export function registerSessionCommands(registry: CommandRegistry): () => void {
    const disposers = [
        registry.register({
            id: SESSION_COMMANDS.rewind,
            title: "Rewind or Fork",
            run: () => {
                if (activeSession() !== undefined) openSessionSheet("rewind");
            },
        }),
        registry.register({
            id: SESSION_COMMANDS.tasks,
            title: "Show Background Tasks",
            run: openBackgroundTasks,
        }),
        registry.register({
            id: SESSION_COMMANDS.compact,
            title: "Compact Conversation",
            run: () => {
                const session = activeSession();
                if (session !== undefined) requestCompaction(session);
            },
        }),
        registry.register({
            id: SESSION_COMMANDS.copy,
            title: "Copy Conversation",
            run: () => {
                const session = activeSession();
                if (session === undefined) return;
                const text = conversationText(session.title, [...session.watch.history, ...session.watch.live]);
                void navigator.clipboard.writeText(text).then(
                    () => showToast("Conversation copied", "success"),
                    () => showToast("The conversation could not be copied", "danger"),
                );
            },
        }),
        registry.register({
            id: SESSION_COMMANDS.quote,
            title: "Quote in Reply",
            needsArgs: true,
            run: (args) => {
                const session = activeSession();
                if (session === undefined || typeof args !== "string" || args.trim() === "") return;
                offerDraft(session.agentId, quoteReply(args));
            },
        }),
    ];
    return () => {
        for (const dispose of disposers) dispose();
    };
}

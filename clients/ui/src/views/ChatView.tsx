import { useCallback, useState } from "react";

import { useChatEntry, type ChatEntry } from "../chat/store.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { Conversation, type ConversationState } from "../session/Conversation.tsx";
import { conversationPaneSnapshot, hasConversationPaneMessages } from "../session/pane-snapshot.ts";
import { usePaneContextProvider } from "../workbench/pane-context.tsx";
import { usePaneTab, usePublishTabTitle } from "../workbench/tab-context.tsx";
import type { ViewProps } from "./env.tsx";

const NO_CHAT = "This tab holds no chat. Open one from Help or with /btw.";

// One session's conversation in a right pane tab. The tab's id picks the chat it shows.
export function ChatView(_props: ViewProps) {
    const contentId = usePaneTab();
    const entry = useChatEntry(contentId);
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    if (entry === undefined) return <p className="view-empty">{NO_CHAT}</p>;
    if (entry.pane === undefined) return null;
    if (bridge === undefined) return <p className="view-empty">This window has no host bridge.</p>;
    return <ChatBody bridge={bridge} entry={entry} contentId={contentId} />;
}

function ChatBody({ bridge, entry, contentId }: { readonly bridge: DesktopBridge; readonly entry: ChatEntry; readonly contentId: string | undefined }) {
    const [state, setState] = useState<ConversationState | undefined>(undefined);
    const onState = useCallback((next: ConversationState) => setState(next), []);
    const named = state?.title;
    usePaneContextProvider(state === undefined || !hasConversationPaneMessages(state.watch.history, state.watch.live)
        ? undefined
        : () => conversationPaneSnapshot(state.title, state.watch.history, state.watch.live));
    // A sidekick keeps its own name: its session inherits the title of the conversation it branched from.
    usePublishTabTitle(entry.kind === "help" ? named ?? entry.title : entry.title);
    if (entry.pane === undefined) return null;
    return (
        <div className="chat-view" data-chat={entry.kind}>
            <Conversation
                bridge={bridge}
                agentId={entry.agentId}
                contentId={contentId}
                pane={entry.pane}
                title={entry.title}
                workspace={entry.folder}
                chat={entry.chat}
                onState={onState}
            />
        </div>
    );
}

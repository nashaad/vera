import { useCallback, useEffect, useState } from "react";

import { chatTabs, type ChatKind } from "../chat/store.ts";

import type { DesktopBridge, SessionPane } from "../protocol/bridge.ts";
import { clearActiveSession, publishActiveSession } from "../session/activeSession.ts";
import { Conversation, SessionMessage, type ConversationState } from "../session/Conversation.tsx";
import { SessionRail } from "../session/SessionRail.tsx";
import { useIsShown } from "../workbench/context.tsx";
import { usePublishTabTitle } from "../workbench/tab-context.tsx";
import { useRouter } from "./router.tsx";
import type { SessionRoute } from "./routes.ts";

export interface SessionPageProps {
    readonly route: SessionRoute;
    readonly pane?: SessionPane;
    readonly contentId?: string;
    readonly primary?: boolean;
    readonly center?: boolean;
    readonly visible?: boolean;
    readonly kind?: ChatKind;
}

export function SessionPage({ route, pane = "main", contentId = route.agentId, primary = true, center = true, visible = true, kind = "session" }: SessionPageProps) {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    if (bridge === undefined) {
        return <SessionMessage title={route.title} text="This window has no host bridge." />;
    }
    return <SessionView bridge={bridge} route={route} pane={pane} contentId={contentId} primary={primary} center={center} visible={visible} kind={kind} />;
}

function SessionView({ bridge, route, pane, contentId, primary, center, visible, kind }: Required<SessionPageProps> & { readonly bridge: DesktopBridge }) {
    const rightPaneShown = useIsShown("rightPane");
    const { missingRestoredSession, dispatchLayout } = useRouter();
    const [named, setNamed] = useState<string | undefined>();
    const confirmHelp = useCallback(() => chatTabs.confirmHelp(contentId, route.agentId), [contentId, route.agentId]);
    usePublishTabTitle(kind === "sidekick" ? route.title : named ?? route.title);
    const publish = useCallback((state: ConversationState) => {
        setNamed(state.title);
        publishActiveSession({ bridge, agentId: route.agentId, contentId, pane, ...state }, primary);
        if (primary && state.watch.failedReason === "not_found") missingRestoredSession(route.agentId);
        // A deleted side chat has nothing to show, so its tab goes too.
        if (kind === "sidekick" && state.watch.failedReason === "not_found") dispatchLayout({ type: "closeTab", tab: contentId, automatic: true });
    }, [bridge, route.agentId, contentId, pane, primary, kind, missingRestoredSession, dispatchLayout]);
    useEffect(() => () => clearActiveSession(contentId), [contentId]);

    return (
        <Conversation
            bridge={bridge}
            agentId={route.agentId}
            contentId={contentId}
            pane={pane}
            primary={primary}
            center={center}
            visible={visible}
            title={route.title}
            workspace={route.workspace}
            chat={route.chat === true}
            onState={publish}
            {...(kind === "help" ? { onHelpSelected: confirmHelp } : {})}
            rail={!primary || rightPaneShown ? null : <SessionRail />}
        />
    );
}

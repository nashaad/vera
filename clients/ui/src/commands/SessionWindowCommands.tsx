import { useEffect, useRef, useState } from "react";

import { useRouter } from "../pages/router.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { sessionPlace, type SessionRoute } from "../pages/routes.ts";
import { backgroundCommandCount } from "../protocol/backgroundCommands.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { CloseBackgroundCommandsSheet, type BackgroundCommandWarning } from "../session/CloseBackgroundCommandsSheet.tsx";
import { DeleteSessionSheet } from "../session/DeleteSessionSheet.tsx";
import type { CommandRegistry } from "./registry.ts";
import { registerSessionWindowCommands, sessionViewPlacement, type DeleteSessionRequest } from "./session-window-commands.ts";

// Registers the session commands that need the router and the session list.
export function SessionWindowCommands({ commands }: { readonly commands: CommandRegistry }) {
    const router = useRouter();
    const { dispatch } = useWorkbench();
    const { connection, listAgents, refreshSessions } = useViewEnvironment();
    const navigation = useRef(router);
    const rows = useRef(connection.sessionRows);
    const listAgentsRef = useRef(listAgents);
    const refreshSessionsRef = useRef(refreshSessions);
    const [warning, setWarning] = useState<BackgroundCommandWarning | undefined>();
    const [deletion, setDeletion] = useState<DeleteSessionRequest | undefined>();
    navigation.current = router;
    rows.current = connection.sessionRows;
    listAgentsRef.current = listAgents;
    refreshSessionsRef.current = refreshSessions;

    useEffect(() => registerSessionWindowCommands(commands, {
        navigate: (route) => navigation.current.navigate(route),
        leaveSession: (contentId) => {
            const placement = sessionViewPlacement(navigation.current.workbench.layout, contentId);
            if (placement === "center") navigation.current.navigate({ kind: "home" });
            else if (placement === "rightPane") dispatch({ type: "closeTab", tab: contentId });
        },
        closeSessionView: (contentId) => {
            const placement = sessionViewPlacement(navigation.current.workbench.layout, contentId);
            if (placement === "rightPane") {
                dispatch({ type: "closeTab", tab: contentId });
            } else if (placement === "center") {
                const route = navigation.current.route;
                if (route.kind === "session" && route.agentId === contentId) navigation.current.navigate({ kind: "home" });
                else dispatch({ type: "closeTab", tab: contentId });
            }
        },
        parentRoute: (agentId): SessionRoute | undefined => {
            const list = rows.current ?? [];
            const parentId = list.find((row) => row.id === agentId)?.parentId;
            const parent = parentId === undefined ? undefined : list.find((row) => row.id === parentId);
            if (parent === undefined) return undefined;
            return { kind: "session", agentId: parent.id, title: parent.name, ...sessionPlace(parent.workspace, parent.chat) };
        },
        bridge: () => window.veraDesktop,
        backgroundCommandCount: (agentId) => backgroundCommandCount(listAgentsRef.current, agentId),
        warnAboutBackgroundCommands: (target, count, confirm) => setWarning({ target, count, confirm }),
        confirmDeleteSession: (request) => setDeletion(request),
        sessionWorking: (agentId) => (rows.current ?? []).some((row) => row.id === agentId && row.status === "working"),
        refreshSessions: () => refreshSessionsRef.current(),
    }), [commands, dispatch]);
    return (
        <>
            {warning === undefined ? null : (
                <CloseBackgroundCommandsSheet
                    warning={warning}
                    onCancel={() => setWarning(undefined)}
                    onConfirm={() => {
                        const current = warning;
                        setWarning(undefined);
                        current.confirm();
                    }}
                />
            )}
            {deletion === undefined ? null : (
                <DeleteSessionSheet
                    request={deletion}
                    onCancel={() => setDeletion(undefined)}
                    onConfirm={() => {
                        const current = deletion;
                        setDeletion(undefined);
                        current.confirm();
                    }}
                />
            )}
        </>
    );
}

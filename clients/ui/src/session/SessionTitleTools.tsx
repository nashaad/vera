import type { MouseEvent } from "react";
import { createPortal } from "react-dom";

import type { MenuEntry } from "../commands/menus.ts";
import { OVERLAY_COMMANDS } from "../commands/overlay-ids.ts";
import { SESSION_COMMANDS } from "../commands/session-commands.ts";
import { SESSION_ROW_COMMANDS } from "../commands/session-window-commands.ts";
import { MoreIcon } from "../components/Icons.tsx";
import { useRouter } from "../pages/router.tsx";
import { useSurface } from "../state/useSurfaces.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { sessionForVisiblePlacement, useActiveSession, type ActiveSession } from "./activeSession.ts";
import { ContextPill } from "./ContextPill.tsx";
import { SessionOverviewButton } from "./SessionOverview.tsx";
import { RenameSheet } from "./RenameSheet.tsx";
import { RewindSheet } from "./RewindSheet.tsx";
import { closeSessionSheet, openSessionSheet, useSessionSheet, type SessionSheet } from "./sessionSheets.ts";
import { SubagentsIndicator } from "./SubagentsIndicator.tsx";
import { SubagentsSheet } from "./SubagentsSheet.tsx";

const SESSION_MENU: readonly MenuEntry[] = [
    { kind: "item", label: "Copy Conversation", command: SESSION_COMMANDS.copy },
    { kind: "separator" },
    { kind: "item", label: "Rewind or Fork…", command: SESSION_COMMANDS.rewind },
    { kind: "item", label: "Compact", command: SESSION_COMMANDS.compact },
    { kind: "item", label: "Subagents", command: SESSION_COMMANDS.subagents },
    { kind: "item", label: "Session Diagnostics…", command: OVERLAY_COMMANDS.diagnostics.id },
];

// The title bar's tools for the open session: running subagents, context use, the overview and the session menu.
// The coordinator has no thread row, so the open chat's menu is where its delete lives.
export function sessionTitleMenu(
    agentId: string,
    title: string,
    workspace: string,
    chat: boolean,
    diagnostics: boolean,
): readonly MenuEntry[] {
    const entries: readonly MenuEntry[] = [
        ...SESSION_MENU,
        { kind: "separator" },
        {
            kind: "item",
            label: "Delete Session…",
            command: SESSION_ROW_COMMANDS.delete,
            args: { agentId, title, workspace, chat },
        },
    ];
    return diagnostics
        ? entries
        : entries.filter((entry) => entry.kind !== "item" || entry.command !== OVERLAY_COMMANDS.diagnostics.id);
}

export function SessionTitleTools() {
    const session = useActiveSession();
    const sheet = useSessionSheet();
    const router = useRouter();
    const { layout, openMenu } = useWorkbench();
    const contextPill = useSurface("contextPill");
    const placed = sessionForVisiblePlacement(router.route, session, layout.locations.rightPane);
    const diagnostics = useSurface("diagnostics") && placed !== undefined;
    if (session === undefined) return null;
    const openSheet = sheet === undefined ? null : createPortal(<OpenSheet sheet={sheet} session={session} />, document.body);
    // The Library covers the center chat, so its tools go with it. A chat showing in the right pane keeps them.
    if (router.route.kind === "library" && placed === undefined) return openSheet;
    const menu = sessionTitleMenu(session.agentId, session.title, session.folder ?? "", session.chat, diagnostics);
    const more = (event: MouseEvent<HTMLButtonElement>): void => {
        const box = event.currentTarget.getBoundingClientRect();
        openMenu(menu, { x: box.left, y: box.bottom });
    };
    return (
        <span className="title-tools">
            <SubagentsIndicator session={session} onOpen={() => openSessionSheet("subagents")} />
            {contextPill ? <ContextPill key={`context-${session.agentId}`} session={session} /> : null}
            <SessionOverviewButton key={`overview-${session.agentId}`} session={session} />
            <button
                type="button"
                className="header-button"
                aria-label="Session menu"
                title="Session menu"
                data-session-menu="true"
                onClick={more}
            >
                <MoreIcon />
            </button>
            {openSheet}
        </span>
    );
}

function OpenSheet({ sheet, session }: { readonly sheet: SessionSheet; readonly session: ActiveSession }) {
    switch (sheet) {
        case "rewind":
            return <RewindSheet session={session} onClose={closeSessionSheet} />;
        case "subagents":
            return <SubagentsSheet session={session} onClose={closeSessionSheet} />;
        case "rename":
            return <RenameSheet session={session} onClose={closeSessionSheet} />;
    }
}

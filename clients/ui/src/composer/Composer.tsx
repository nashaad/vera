import type { DraftCaptureOwner } from "./draft-capture-owner.ts";
import type { DesktopBridge, SessionPane } from "../protocol/bridge.ts";
import type { SessionWatch } from "../session/model.ts";
import type { HomeRoute } from "../pages/routes.ts";
import type { AgentStart } from "../session/agentGate.ts";
import { NewChatComposer } from "./NewChatComposer.tsx";
import { SessionComposer } from "./SessionComposer.tsx";

export interface SessionComposerProps {
    readonly mode: "session";
    readonly bridge: DesktopBridge;
    readonly agentId: string;
    readonly contentId?: string;
    // The connection the session is watched on; the main pane unless a Chat tab shows it.
    readonly pane?: SessionPane;
    readonly primary?: boolean;
    readonly watch: SessionWatch;
    readonly send: (line: string) => void;
    readonly folder: string | undefined;
    readonly chat: boolean;
    // Runs after the host moved the session to another folder.
    readonly onMoved: () => void;
    // Runs after a move is refused; the caller reopens the watch if the host closed it.
    readonly onMoveRefused: () => void;
    // What the session has answered about the agent it was opened for; a held first prompt waits on it.
    readonly agentStart: AgentStart;
    readonly onAttachEnabled?: (enabled: boolean) => void;
}

export interface NewChatComposerProps {
    readonly mode: "new";
    readonly bridge: DesktopBridge;
    readonly active?: boolean;
    readonly captureOwner?: DraftCaptureOwner;
    readonly draftRoute?: HomeRoute;
    // The folder the new session starts in until another is chosen.
    readonly folder?: string;
}

export type ComposerProps = SessionComposerProps | NewChatComposerProps;

export function Composer(props: ComposerProps) {
    return props.mode === "session" ? <SessionComposer {...props} /> : <NewChatComposer {...props} />;
}

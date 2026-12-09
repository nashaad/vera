import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import { FIND_SHORTCUT } from "../commands/keys.ts";
import { showTarget } from "../commands/show-target.ts";
import { Composer } from "../composer/Composer.tsx";
import { searchResultFindReady } from "../find/search-result.ts";
import { useNoticePage } from "../pagepane/useNoticePage.ts";
import { EmptyTranscript } from "../projects/ProjectStart.tsx";
import { useOpenThreadTitles } from "../projects/names.ts";
import { openProjectThread } from "../projects/open.ts";
import { useProjectView } from "../projects/selection.ts";
import { projectThreads, shortProjectSessionId } from "../projects/threadRows.ts";
import type { DesktopBridge, SessionPane } from "../protocol/bridge.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import { pageKindId } from "../pagepane/kinds.ts";
import { CompactionStatus } from "./LiveStatus.tsx";
import { canStart, watchEnded } from "./liveSession.ts";
import { MAX_HISTORY_BLOCKS, type SessionWatch } from "./model.ts";
import { messageActionsBusy } from "./message-action-rules.ts";
import { QueueStrip } from "./QueueStrip.tsx";
import { RequestCards } from "./RequestCards.tsx";
import { holdsTurn, paneAnswerContext } from "./requests.ts";
import { StartSessionButton } from "./StartSession.tsx";
import { SubagentCardsProvider } from "./SubagentCards.tsx";
import { Transcript } from "./Transcript.tsx";
import { TranscriptDrop } from "./TranscriptDrop.tsx";
import { transcriptDropEnabled } from "./transcript-drop-label.ts";
import { watchOpening } from "./transcript.ts";
import { MessageActionDialog } from "./UserMessage.tsx";
import { useMessageActions } from "./useMessageActions.ts";
import { usePinnedScroll } from "./usePinnedScroll.ts";
import { useSessionWatch } from "./useSessionWatch.ts";
import { useSlowOpening } from "./useSlowOpening.ts";
import { useStartAgent } from "./useStartAgent.ts";
import { HELP_AGENT } from "../chat/help.ts";
import { abortCommand, releaseQueuedCommand } from "./wire.ts";

// What the page publishes about the session it shows.
export interface ConversationState {
    readonly title: string;
    readonly folder: string | undefined;
    readonly chat: boolean;
    readonly watch: SessionWatch;
    readonly send: (line: string) => void;
    readonly start: () => void;
    readonly attachEnabled: boolean;
}

export interface ConversationProps {
    readonly bridge: DesktopBridge;
    readonly agentId: string;
    readonly contentId?: string;
    // The connection this conversation reads and writes; each place that shows one has its own.
    readonly pane: SessionPane;
    readonly primary?: boolean;
    readonly center?: boolean;
    readonly visible?: boolean;
    // What the session is called and where it runs until the session list carries its row.
    readonly title: string;
    readonly workspace: string | undefined;
    readonly chat: boolean;
    readonly rail?: ReactNode;
    readonly onState?: (state: ConversationState) => void;
    readonly onHelpSelected?: () => void;
}

// One session's transcript, request cards and composer. The page and each Chat tab show it.
export function Conversation({ bridge, agentId, contentId, pane, primary = pane === "main", center = pane === "main", visible = true, title: fallbackTitle, workspace, chat: fallbackChat, rail, onState, onHelpSelected }: ConversationProps) {
    const { connection, refreshSessions, getWorkRows } = useViewEnvironment();
    const connected = connection.phase === "attached";
    const workbench = useWorkbench();
    const { run, layout } = workbench;
    const discoverShown = layout.locations.rightPane.visible
        && layout.locations.rightPane.activeTab?.container.id === pageKindId(DISCOVER_PAGE_PATH);
    // The host asks the window to open a screen; an id it does not know is ignored.
    const onShow = useCallback((target: string) => {
        showTarget(target, run);
    }, [run]);
    // Only the primary session opens page tabs for live notices.
    const noticePage = useNoticePage();
    const { watch, loadOlder, send, ended: closedByHost, reattach, start } = useSessionWatch(bridge, agentId, connected, pane, onShow, primary ? noticePage : undefined);
    const agentStart = useStartAgent(bridge, agentId, watch.phase === "attached", send, pane);
    const helpRefused = agentStart.name === HELP_AGENT ? agentStart.refused : undefined;
    // The host ended this session's watch while it moved; open it again and read the row's new folder.
    const onMoved = useCallback(() => {
        reattach();
        refreshSessions();
    }, [reattach, refreshSessions]);
    // A refused move closes the watch first when the host had started moving the session; reopen it then, and only then.
    const onMoveRefused = useCallback(() => {
        if (closedByHost()) reattach();
    }, [closedByHost, reattach]);
    const row = connection.sessionRows?.find((candidate) => candidate.id === agentId);
    const projectView = useProjectView();
    // A thread's title comes from the project's thread list, read from the loaded rows and one
    // lookup for a thread outside them. Undefined when neither has a name.
    const threadTitle = useOpenThreadTitles({
        view: projectView,
        coordinatorId: agentId,
        rows: connection.sessionRows,
        attached: connected,
        request: getWorkRows,
    });
    const folder = row === undefined || row.workspace.length === 0 ? workspace : row.workspace;
    const chat = row?.chat ?? fallbackChat;
    const openThreadByTitle = useCallback((title: string) => {
        const project = projectView?.project;
        if (project === undefined) return;
        const thread = projectThreads(project).find((entry) =>
            threadTitle(entry.id) === title
            || shortProjectSessionId(entry.id) === title);
        if (thread === undefined) return;
        const rows = { get: (id: string) => connection.sessionRows?.find((candidate) => candidate.id === id) };
        openProjectThread(workbench, project, thread, rows);
    }, [projectView, threadTitle, workbench, connection.sessionRows]);
    const scroller = usePinnedScroll();
    const blocks = useMemo(() => [...watch.history, ...watch.live], [watch.history, watch.live]);
    const running = watch.status !== "idle";
    const compacting = watch.compaction?.phase === "started" ? watch.compaction : undefined;
    // A running turn shows the compaction on its own status line; otherwise the line stands alone at the end.
    const liveTurn = running && blocks.length > 0;
    const title = watch.title ?? row?.name ?? fallbackTitle;
    const messageActions = useMessageActions(bridge, agentId, title, chat, watch, send);
    const actionsBusy = watch.agentId !== agentId || messageActionsBusy(watch);
    const slowOpening = useSlowOpening(watch);
    const [attachEnabled, setAttachEnabled] = useState(false);

    useLayoutEffect(() => {
        const ready = searchResultFindReady(agentId, center, watch, scroller.preservePosition);
        if (ready !== undefined) run(FIND_SHORTCUT.command, ready);
    }, [agentId, center, run, scroller.preservePosition, watch.agentId, watch.loaded]);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.defaultPrevented || event.key !== "Escape" || event.ctrlKey || event.metaKey
            || event.altKey || event.shiftKey || event.nativeEvent.isComposing || !running
            || watch.requests.length > 0) return;
        const target = event.target;
        if (!(target instanceof HTMLElement)
            || !target.matches(".composer-input, .transcript-scroll")) return;
        if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-popover]') !== null) return;
        event.preventDefault();
        const input = event.currentTarget.querySelector<HTMLTextAreaElement>(".composer-input");
        const hasDraft = (input?.value.trim().length ?? 0) > 0
            || event.currentTarget.querySelector(".chip-file") !== null;
        send(!hasDraft && watch.queue.length > 0 ? releaseQueuedCommand("one") : abortCommand());
    };

    useEffect(() => {
        if (visible && watch.agentId === agentId && watch.phase === "attached") bridge.reportCutShortOpened?.(agentId);
    }, [agentId, bridge, visible, watch.agentId, watch.phase]);
    useEffect(() => {
        onState?.({ title, folder, chat, watch, send, start, attachEnabled });
    }, [onState, title, folder, chat, watch, send, start, attachEnabled]);
    useEffect(() => {
        if (agentStart.name === HELP_AGENT && agentStart.selected) onHelpSelected?.();
    }, [agentStart, onHelpSelected]);

    const ended = watchEnded(watch);
    const startable = canStart(watch);
    const showMessage = blocks.length === 0 && (ended || slowOpening);
    const body = showMessage ? (
        <SessionMessage
            title={title}
            text={ended ? watch.error ?? "The session closed." : "Opening the session."}
            {...(startable ? { onStart: start } : {})}
        />
    ) : (
        <div className="transcript-scroll" ref={scroller.ref} onScroll={scroller.onScroll} data-session={agentId} data-phase={watch.phase} tabIndex={0}>
            <div className="transcript">
                <div className="transcript-inner">
                    {watch.hasOlder && watch.history.length >= MAX_HISTORY_BLOCKS ? (
                        <p className="trim-strip" data-limit="true">Earlier messages are past what this view keeps loaded.</p>
                    ) : watch.hasOlder ? (
                        <button type="button" className="trim-strip" disabled={watch.loadingOlder} onClick={loadOlder}>
                            {watch.loadingOlder ? "Loading earlier messages" : "Show earlier messages"}
                        </button>
                    ) : null}
                    {blocks.length === 0 ? (
                        watchOpening(watch) ? null : <EmptyTranscript agentId={agentId} contentId={contentId} />
                    ) : (
                        <SubagentCardsProvider parentId={agentId} blocks={blocks} enabled={primary}>
                            <Transcript
                                sessionId={agentId}
                                blocks={blocks}
                                running={running}
                                threadTitle={threadTitle}
                                onOpenThread={openThreadByTitle}
                                status={watch.status !== "idle" && holdsTurn(watch.requests) ? "waiting" : watch.status}
                                {...(watch.retry === undefined ? {} : { retry: watch.retry })}
                                {...(folder === undefined ? {} : { folder })}
                                {...(compacting === undefined || !liveTurn ? {} : { compaction: compacting })}
                                replyMenu
                                messageActions={messageActions}
                                messageActionsBusy={actionsBusy}
                            />
                        </SubagentCardsProvider>
                    )}
                    {compacting === undefined || liveTurn ? null : <CompactionStatus compaction={compacting} />}
                    {ended ? (
                        <div className="transcript-notice" data-tone="warning" data-start={startable}>
                            <span>{watch.error ?? "The session closed."}</span>
                            {startable ? <StartSessionButton onStart={start} /> : null}
                        </div>
                    ) : null}
                    {helpRefused === undefined ? null : (
                        <div className="transcript-notice" data-tone="warning">
                            <span>{`Help did not start. ${helpRefused}`}</span>
                        </div>
                    )}
                    <RequestCards
                        key={agentId}
                        requests={watch.requests}
                        send={send}
                        running={running}
                        {...paneAnswerContext(pane, watch.approval, primary)}
                    />
                    <QueueStrip queue={watch.queue} onRelease={() => send(releaseQueuedCommand("one"))} />
                </div>
            </div>
        </div>
    );

    return (
        <div className="session-page" data-pane={pane} data-center={center} hidden={!visible} onKeyDown={onKeyDown}>
            <div className="session-body">
                <TranscriptDrop agentId={agentId} enabled={transcriptDropEnabled(attachEnabled, connected, ended, false, watch.agentId === agentId)}>
                    {body}
                </TranscriptDrop>
                {rail}
            </div>
            <MessageActionDialog actions={messageActions} busy={actionsBusy} />
            <div className="composer-wrap">
                <div data-discover-agent={agentId} />
                <Composer
                    key={agentId}
                    mode="session"
                    bridge={bridge}
                    agentId={agentId}
                    contentId={contentId}
                    pane={pane}
                    primary={primary}
                    watch={watch}
                    send={send}
                    folder={folder}
                    chat={chat}
                    onMoved={onMoved}
                    onMoveRefused={onMoveRefused}
                    agentStart={agentStart}
                    onAttachEnabled={setAttachEnabled}
                />
                {discoverShown ? <p className="composer-discover-note">No scores or prices in the chat. Compare models in Discover.</p> : null}
            </div>
        </div>
    );
}

interface SessionMessageProps {
    readonly title: string;
    readonly text: string;
    readonly onStart?: () => void;
}

export function SessionMessage({ title, text, onStart }: SessionMessageProps) {
    return (
        <div className="transcript-scroll">
            <div className="transcript">
                <div className="transcript-inner">
                    <div className="session-message">
                        <h2 className="empty-state-title">{title}</h2>
                        <p className="empty-state-text">{text}</p>
                        {onStart === undefined ? null : (
                            <div className="session-message-action">
                                <StartSessionButton onStart={onStart} />
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

import { Fragment, memo, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { PROJECT_CHAT_FORWARDED_SOURCE } from "../../../../src/model/forwarded-source.ts";
import { SESSION_COMMANDS } from "../commands/session-commands.ts";
import { CheckIcon, ChevronRightIcon, CopyIcon, MoreIcon } from "../components/Icons.tsx";
import { relativeTime } from "../protocol/sessions.ts";
import { projectThreads, shortProjectSessionId, type ThreadChipState } from "../projects/threadRows.ts";
import { useProjectView } from "../projects/selection.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { type FileChange, latestChecklist } from "./changes.ts";
import { copyText } from "./copyText.ts";
import { BriefCard } from "./BriefCard.tsx";
import { DiffRollup } from "./DiffRollup.tsx";
import { estimateTokens, LiveStatus, TaskCard } from "./LiveStatus.tsx";
import { DeliveryRow, NoticeRow, SubstitutionRow } from "./NoticeRows.tsx";
import { Markdown } from "./Markdown.tsx";
import { exactWhen, formatWhen } from "./message-time.ts";
import type { AgentRunStatus, Block, CompactionState, RetryState, ThoughtBlock } from "./model.ts";
import { RunSegments } from "./SubagentCards.tsx";
import { SentImageCards } from "./SentImageCards.tsx";
import { UserMessage, forwardedLabel } from "./UserMessage.tsx";
import type { MessageActionControls, MessageActionState, MessageActions } from "./useMessageActions.ts";
import { keepTurns, type Run, type Turn, type TurnRender } from "./turns.ts";
import { threadChipKnown, threadChipLabel, threadChips, type ThreadChipRef } from "./threadChips.ts";

function formatSeconds(total: number): string {
    const seconds = Math.max(1, Math.round(total));
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

// Seconds from the turn's prompt to its last recorded block, when both carry a time.
function turnSeconds(turn: Turn): number | undefined {
    const start = turn.user?.at ?? turn.work[0]?.at;
    const ends = [...turn.work, ...(turn.answer === undefined ? [] : [turn.answer])];
    const end = ends.reduce<number | undefined>((latest, block) => block.at ?? latest, undefined);
    if (start === undefined || end === undefined || end < start) return undefined;
    return (end - start) / 1000;
}

export interface TranscriptProps {
    readonly sessionId?: string;
    readonly blocks: readonly Block[];
    // True while the agent is working; the last turn then shows its work open and no actions.
    readonly running: boolean;
    // The session folder, used to show changed files relative to it.
    readonly folder?: string;
    // What the agent is doing, for the status line at the end of the live turn.
    readonly status?: AgentRunStatus;
    // Set while a failed model request waits to be tried again.
    readonly retry?: RetryState;
    // Only the open session's own transcript, since the menu's commands act on that session.
    readonly replyMenu?: boolean;
    // A compaction running inside the live turn takes the turn's status line.
    readonly compaction?: CompactionState;
    readonly messageActions?: MessageActions;
    readonly messageActionsBusy?: boolean;
    // The project thread list's name for a thread, or undefined when the list has none.
    readonly threadTitle?: (threadId: string) => string | undefined;
    // The live state of a thread a chip names; undefined when the project does not list it yet.
    readonly threadState?: (chip: ThreadChipRef) => ThreadChipState | undefined;
    // Opens the project thread a chip names.
    readonly onOpenThread?: (chip: ThreadChipRef) => void;
}

export function Transcript({ sessionId, blocks, running, folder, status = "working", retry, replyMenu = false, compaction, messageActions, messageActionsBusy = false, threadTitle, threadState, onOpenThread }: TranscriptProps) {
    const reasoning = useDesktopFlags().showReasoning === "on";
    // A thread whose transcript starts with the person's forwarded message shows the
    // coordinator's brief as a collapsed line under it. Older threads keep the full card.
    // Only a forward that comes before the brief counts, so a later relay cannot hide it.
    const collapsedBriefs = useMemo(() => {
        const collapsed = new Set<string>();
        let forwarded = false;
        for (const block of blocks) {
            if (block.kind !== "user") continue;
            if (block.brief !== undefined) {
                if (forwarded) collapsed.add(block.key);
            } else if (block.forwardedFrom === PROJECT_CHAT_FORWARDED_SOURCE) {
                forwarded = true;
            }
        }
        return collapsed;
    }, [blocks]);
    const kept = useRef<ReadonlyMap<string, TurnRender>>(new Map());
    const renders = useMemo<readonly TurnRender[]>(() => {
        const next = keepTurns(kept.current, blocks, { reasoning });
        kept.current = next.byKey;
        return next.renders;
    }, [blocks, reasoning]);
    return (
        <>
            {renders.map((render, index) => {
                const live = running && index === renders.length - 1;
                return (
                    <TurnView
                        key={render.turn.key}
                        turn={render.turn}
                        sessionId={sessionId}
                        threadTitle={threadTitle}
                        threadState={threadState}
                        onOpenThread={onOpenThread}
                        rollups={render.rollups}
                        runs={render.runs}
                        folder={folder}
                        first={index === 0}
                        briefCollapsed={render.turn.user !== undefined && collapsedBriefs.has(render.turn.user.key)}
                        live={live}
                        waiting={live && status === "waiting"}
                        retry={live ? retry : undefined}
                        compaction={live ? compaction : undefined}
                        replyMenu={replyMenu}
                        messageActionControls={messageActions?.controls}
                        messageActionState={messageActions?.state !== undefined && messageActions.state.block.key === render.turn.user?.key ? messageActions.state : undefined}
                        messageActionPending={messageActions?.state !== undefined}
                        messageActionsBusy={messageActionsBusy}
                    />
                );
            })}
        </>
    );
}

interface TurnViewProps {
    readonly turn: Turn;
    readonly sessionId: string | undefined;
    readonly threadTitle: ((threadId: string) => string | undefined) | undefined;
    readonly threadState: ((chip: ThreadChipRef) => ThreadChipState | undefined) | undefined;
    readonly onOpenThread: ((chip: ThreadChipRef) => void) | undefined;
    readonly rollups: ReadonlyMap<number, readonly FileChange[]>;
    readonly runs: ReadonlyMap<number, Run>;
    readonly folder?: string;
    readonly first: boolean;
    readonly briefCollapsed: boolean;
    readonly live: boolean;
    readonly waiting: boolean;
    readonly retry: RetryState | undefined;
    readonly compaction: CompactionState | undefined;
    readonly replyMenu: boolean;
    readonly messageActionControls?: MessageActionControls;
    readonly messageActionState?: MessageActionState;
    readonly messageActionPending: boolean;
    readonly messageActionsBusy: boolean;
}

// Characters the turn has produced so far, reasoning included, for the status line's token estimate.
function writtenCharacters(turn: Turn): number {
    const answer = turn.answer?.text.length ?? 0;
    return turn.work.reduce((total, block) => total + (block.kind === "text" ? block.text.length : 0), answer) + turn.thoughtCharacters;
}

const TurnView = memo(function TurnView({ turn, sessionId, threadTitle, threadState, onOpenThread, rollups, runs, folder, first, briefCollapsed, live, waiting, retry, compaction, replyMenu, messageActionControls, messageActionState, messageActionPending, messageActionsBusy }: TurnViewProps) {
    const [open, setOpen] = useState(true);
    const seconds = turnSeconds(turn);
    const showWork = open || live;
    // While the turn ends in a run of calls, the status line names the call and the run draws nothing yet.
    const liveRunEnd = live && turn.answer === undefined ? turn.work.length - 1 : -1;
    const liveRun = [...runs.values()].find((run) => run.end === liveRunEnd);
    const checklist = live ? latestChecklist(turn.work) : undefined;
    const projectView = useProjectView();
    const chips = threadChips(turn, sessionId, projectView, threadTitle);
    const knownThread = (title: string): boolean => projectView !== undefined
        && projectThreads(projectView.project).some((entry) =>
            (threadTitle?.(entry.id) ?? shortProjectSessionId(entry.id)) === title);
    const ready = turn.answer === undefined || onOpenThread === undefined
        ? undefined
        : readyThreadNotice(turn.answer.text, knownThread, (title) => onOpenThread({ title, byTitle: true }));
    return (
        <div className="turn">
            {turn.user === undefined ? null : turn.user.brief !== undefined ? (
                <BriefCard block={turn.user} brief={turn.user.brief} collapsed={briefCollapsed} />
            ) : (
                <UserMessage block={turn.user} first={first && turn.user.forwardedFrom !== PROJECT_CHAT_FORWARDED_SOURCE} busy={messageActionsBusy} controls={messageActionControls} state={messageActionState} actionPending={messageActionPending} />
            )}
            {turn.work.length > 0 && !live ? (
                <button type="button" className="working-head" aria-expanded={open} onClick={() => setOpen(!open)}>
                    {seconds === undefined ? "Worked" : `Worked for ${formatSeconds(seconds)}`}
                    <ChevronRightIcon className="chev" />
                </button>
            ) : null}
            {showWork ? turn.work.map((block, index) => {
                const changes = rollups.get(index);
                const run = runs.get(index);
                const showRun = run !== undefined && !run.quiet;
                return (
                    <Fragment key={block.key}>
                        {block.kind === "tools" ? (showRun ? <RunSegments calls={run.calls} cardsOnly={run.end === liveRunEnd} /> : null) : (
                            <BlockView block={block} next={turn.work[index + 1] ?? turn.answer} />
                        )}
                        {changes === undefined ? null : <DiffRollup changes={changes} folder={folder} sessionId={sessionId} />}
                    </Fragment>
                );
            }) : null}
            {turn.answer === undefined ? null : <>
                {ready ?? <Markdown text={turn.answer.text} entryId={turn.answer.entryId} fade={live} />}
            </>}
            {chips.length === 0 ? null : <div className="thread-chips">
                {chips.map((chip) => {
                    const state = threadState?.(chip) ?? (chip.running === true || chip.started === true ? "running" : "idle");
                    const label = threadChipLabel(chip.title, state);
                    const known = threadChipKnown(chip, projectView, threadTitle);
                    return known && onOpenThread !== undefined
                        ? <button key={chip.threadId ?? chip.title} type="button" className="thread-chip" data-state={state}
                            title={chip.title} aria-label={label} onClick={() => onOpenThread(chip)}>
                            <ThreadChipIcon state={state} />
                            <span className="thread-chip-title">{chip.title}</span>
                        </button>
                        : <span key={chip.threadId ?? chip.title} className="thread-chip" data-state={state} role="img"
                            title={chip.title} aria-label={label}>
                            <ThreadChipIcon state={state} />
                            <span className="thread-chip-title">{chip.title}</span>
                        </span>;
                })}
            </div>}
            {checklist === undefined ? null : <TaskCard checklist={checklist} />}
            {live ? (
                <LiveStatus
                    {...(turn.user?.at === undefined ? {} : { since: turn.user.at })}
                    calls={liveRun?.calls ?? []}
                    streaming={turn.answer !== undefined}
                    tokens={estimateTokens(writtenCharacters(turn))}
                    waiting={waiting}
                    {...(retry === undefined ? {} : { retry })}
                    {...(compaction === undefined ? {} : { compaction })}
                />
            ) : null}
            {!live && (turn.answer !== undefined || turn.work.length > 0) ? <TurnActions turn={turn} replyMenu={replyMenu} /> : null}
        </div>
    );
});

// One chip per thread a coordinator message starts or messages, under the message.
function ThreadChipIcon({ state }: { readonly state: ThreadChipState }) {
    switch (state) {
        case "running":
            return <span className="session-spinner thread-chip-spinner" aria-hidden="true" />;
        case "needs_you":
            return <span className="thread-chip-mark" data-state="needs_you" aria-hidden="true">!</span>;
        case "ready_for_review":
            return <span className="thread-chip-mark" data-state="ready_for_review" aria-hidden="true"><CheckIcon /></span>;
        case "done":
            return <CheckIcon className="thread-chip-check" />;
        case "idle":
            return null;
    }
}

// The answer a coordinator posts when a new thread starts. Only the whole-answer form is linked,
// so a notice inside a longer reply keeps its Markdown.
function readyThreadNotice(text: string, known: (title: string) => boolean, onOpen: (title: string) => void): ReactNode | undefined {
    const match = /^\s*The new thread is ready:\s*\*\*(.+?)\*\*\.?\s*$/.exec(text);
    const title = match?.[1];
    if (title === undefined || !known(title)) return undefined;
    return <div className="thread-ready">
        {"The new thread is ready: "}
        <button type="button" className="thread-link" onClick={() => onOpen(title)}>{title}</button>.
    </div>;
}

const BlockView = memo(function BlockView({ block, next }: { readonly block: Block; readonly next?: Block }) {
    switch (block.kind) {
        case "user":
            if (block.brief !== undefined) return <BriefCard block={block} brief={block.brief} />;
            return <div className="user-bubble-row"><div className="user-bubble" data-find-entry={block.entryId}>{forwardedLabel(block.forwardedFrom)}{block.text}<SentImageCards attachments={block.attachments ?? []} blockKey={block.key} /></div></div>;
        case "thought":
            return <Thought block={block} next={next} />;
        case "text":
            return <Markdown text={block.text} entryId={block.entryId} />;
        case "tools":
            return null;
        case "notice":
            return <NoticeRow block={block} />;
        case "substitution":
            return <SubstitutionRow block={block} />;
        case "delivery":
            return <DeliveryRow block={block} />;
    }
});

function Thought({ block, next }: { readonly block: ThoughtBlock; readonly next?: Block }) {
    const [open, setOpen] = useState(false);
    // A count with no text: nothing to show or expand.
    if (block.hiddenCharacters !== undefined && block.text === "") return null;
    if (block.live) {
        const lines = block.text.trim().split("\n");
        return (
            <div className="thinking-live" data-find-entry={block.entryId}>
                <span className="dots">···</span>
                <span className="line">{lines[lines.length - 1] ?? ""}</span>
            </div>
        );
    }
    const seconds = block.at !== undefined && next?.at !== undefined && next.at >= block.at
        ? (next.at - block.at) / 1000
        : undefined;
    return (
        <>
            <button type="button" className="thought-line" aria-expanded={open} onClick={() => setOpen(!open)}>
                Thought{seconds === undefined ? null : <span className="dur">{formatSeconds(seconds)}</span>}
                <ChevronRightIcon className="chev" />
            </button>
            {open ? <div className="thought-body" data-find-entry={block.entryId}>{block.text}</div> : null}
        </>
    );
}

function turnText(turn: Turn): string {
    if (turn.answer !== undefined) return turn.answer.text;
    return turn.work.filter((block) => block.kind === "text").map((block) => block.text).join("\n\n");
}

function TurnActions({ turn, replyMenu }: { readonly turn: Turn; readonly replyMenu: boolean }) {
    const [copied, setCopied] = useState(false);
    const text = turnText(turn);
    const at = turn.user?.at ?? turn.work[0]?.at;
    const copy = async (): Promise<void> => {
        if (!(await copyText(text))) return;
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
    };
    return (
        <div className="turn-actions">
            {text === "" ? null : (
                <button type="button" className="icon-button" title={copied ? "Copied" : "Copy reply"} onClick={() => void copy()}>
                    {copied ? <CheckIcon /> : <CopyIcon />}
                </button>
            )}
            {replyMenu ? <ReplyMenuButton text={text} /> : null}
            <span className="when" title={exactWhen(at)}>{formatWhen(at)}</span>
        </div>
    );
}

function ReplyMenuButton({ text }: { readonly text: string }) {
    const { openMenu } = useWorkbench();
    const open = (event: MouseEvent<HTMLButtonElement>): void => {
        const box = event.currentTarget.getBoundingClientRect();
        openMenu([
            ...(text === "" ? [] : [{ kind: "item" as const, label: "Quote in Reply", command: SESSION_COMMANDS.quote, args: text, icon: "quote" as const }]),
            { kind: "item", label: "Rewind or Fork…", command: SESSION_COMMANDS.rewind, icon: "rewind" },
        ], { x: box.left, y: box.bottom });
    };
    return (
        <button type="button" className="icon-button" title="More" aria-label="Reply menu" aria-haspopup="menu" onClick={open}>
            <MoreIcon />
        </button>
    );
}

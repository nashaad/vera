import { Fragment, memo, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { PROJECT_CHAT_FORWARDED_SOURCE } from "../../../../src/model/forwarded-source.ts";
import { SESSION_COMMANDS } from "../commands/session-commands.ts";
import { CheckIcon, ChevronRightIcon, CopyIcon, MoreIcon } from "../components/Icons.tsx";
import { relativeTime } from "../protocol/sessions.ts";
import { projectThreads, shortProjectSessionId } from "../projects/threadRows.ts";
import { useProjectView, type ProjectView } from "../projects/selection.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { type FileChange, latestChecklist } from "./changes.ts";
import { copyText } from "./copyText.ts";
import { BriefCard } from "./BriefCard.tsx";
import { DiffRollup } from "./DiffRollup.tsx";
import { estimateTokens, LiveStatus, TaskCard } from "./LiveStatus.tsx";
import { DeliveryRow, NoticeRow, SubstitutionRow } from "./NoticeRows.tsx";
import { Markdown } from "./Markdown.tsx";
import type { AgentRunStatus, Block, CompactionState, RetryState, ThoughtBlock } from "./model.ts";
import { RunSegments } from "./SubagentCards.tsx";
import { SentImageCards } from "./SentImageCards.tsx";
import { keepTurns, type Run, type Turn, type TurnRender } from "./turns.ts";

function formatSeconds(total: number): string {
    const seconds = Math.max(1, Math.round(total));
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function formatWhen(at: number | undefined): string {
    const age = relativeTime(at, Date.now());
    if (age === "") return "";
    return age === "now" ? "just now" : `${age} ago`;
}

function exactWhen(at: number | undefined): string | undefined {
    return at === undefined ? undefined : new Date(at).toLocaleString();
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
    // The project thread list's name for a thread, or undefined when the list has none.
    readonly threadTitle?: (threadId: string) => string | undefined;
}

export function Transcript({ sessionId, blocks, running, folder, status = "working", retry, replyMenu = false, compaction, threadTitle }: TranscriptProps) {
    const reasoning = useDesktopFlags().showReasoning === "on";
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
                        rollups={render.rollups}
                        runs={render.runs}
                        folder={folder}
                        first={index === 0}
                        live={live}
                        waiting={live && status === "waiting"}
                        retry={live ? retry : undefined}
                        compaction={live ? compaction : undefined}
                        replyMenu={replyMenu}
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
    readonly rollups: ReadonlyMap<number, readonly FileChange[]>;
    readonly runs: ReadonlyMap<number, Run>;
    readonly folder?: string;
    readonly first: boolean;
    readonly live: boolean;
    readonly waiting: boolean;
    readonly retry: RetryState | undefined;
    readonly compaction: CompactionState | undefined;
    readonly replyMenu: boolean;
}

// Characters the turn has produced so far, reasoning included, for the status line's token estimate.
function writtenCharacters(turn: Turn): number {
    const answer = turn.answer?.text.length ?? 0;
    return turn.work.reduce((total, block) => total + (block.kind === "text" ? block.text.length : 0), answer) + turn.thoughtCharacters;
}

const TurnView = memo(function TurnView({ turn, sessionId, threadTitle, rollups, runs, folder, first, live, waiting, retry, compaction, replyMenu }: TurnViewProps) {
    const [open, setOpen] = useState(true);
    const seconds = turnSeconds(turn);
    const showWork = open || live;
    // While the turn ends in a run of calls, the status line names the call and the run draws nothing yet.
    const liveRunEnd = live && turn.answer === undefined ? turn.work.length - 1 : -1;
    const liveRun = [...runs.values()].find((run) => run.end === liveRunEnd);
    const checklist = live ? latestChecklist(turn.work) : undefined;
    const projectView = useProjectView();
    const relay = threadRelayLabel(turn, sessionId, projectView, threadTitle);
    return (
        <div className="turn">
            {turn.user === undefined ? null : turn.user.brief !== undefined ? (
                <BriefCard block={turn.user} brief={turn.user.brief} />
            ) : first ? (
                <div className="user-turn" data-find-entry={turn.user.entryId}>{forwardedLabel(turn.user.forwardedFrom)}{turn.user.text}<SentImageCards attachments={turn.user.attachments ?? []} /></div>
            ) : (
                <div className="user-bubble-row"><div className="user-bubble" data-find-entry={turn.user.entryId}>{forwardedLabel(turn.user.forwardedFrom)}{turn.user.text}<SentImageCards attachments={turn.user.attachments ?? []} /></div></div>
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
                {relay === undefined ? null : <div className="user-forwarded user-forwarded-thread" title={relay}>{`> ${relay}`}</div>}
                <Markdown text={turn.answer.text} entryId={turn.answer.entryId} fade={live} />
            </>}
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

// A coordinator turn that starts or messages a thread is labelled with that thread.
export function threadRelayLabel(
    turn: Turn,
    sessionId: string | undefined,
    view: ProjectView | undefined,
    threadTitle?: (threadId: string) => string | undefined,
): string | undefined {
    if (sessionId === undefined || view === undefined || view.coordinatorId !== sessionId) return undefined;
    const threads = projectThreads(view.project);
    for (let blockIndex = turn.work.length - 1; blockIndex >= 0; blockIndex -= 1) {
        const block = turn.work[blockIndex];
        if (block?.kind !== "tools") continue;
        for (let callIndex = block.calls.length - 1; callIndex >= 0; callIndex -= 1) {
            const call = block.calls[callIndex];
            if (call === undefined) continue;
            if (call.tool === "start_thread" && typeof call.args.title === "string" && call.args.title !== "") return call.args.title;
            if (call.tool !== "message_thread" || typeof call.args.thread_id !== "string") continue;
            const thread = threads.find((candidate) => candidate.id === call.args.thread_id);
            if (thread === undefined) continue;
            const title = threadTitle?.(thread.id);
            return title === undefined || title === "" ? shortProjectSessionId(thread.id) : title;
        }
    }
    return undefined;
}

function forwardedLabel(from: string | undefined): ReactNode {
    if (from === PROJECT_CHAT_FORWARDED_SOURCE) return <div className="user-forwarded">Forwarded from project chat</div>;
    // Any other source names the thread a relayed message came from.
    return from === undefined || from === "" ? null : <div className="user-forwarded user-forwarded-thread" title={from}>{`> ${from}`}</div>;
}

const BlockView = memo(function BlockView({ block, next }: { readonly block: Block; readonly next?: Block }) {
    switch (block.kind) {
        case "user":
            if (block.brief !== undefined) return <BriefCard block={block} brief={block.brief} />;
            return <div className="user-bubble-row"><div className="user-bubble" data-find-entry={block.entryId}>{forwardedLabel(block.forwardedFrom)}{block.text}<SentImageCards attachments={block.attachments ?? []} /></div></div>;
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
            ...(text === "" ? [] : [{ kind: "item" as const, label: "Quote in Reply", command: SESSION_COMMANDS.quote, args: text }]),
            { kind: "item", label: "Rewind or Fork…", command: SESSION_COMMANDS.rewind },
        ], { x: box.left, y: box.bottom });
    };
    return (
        <button type="button" className="icon-button" title="More" aria-label="Reply menu" aria-haspopup="menu" onClick={open}>
            <MoreIcon />
        </button>
    );
}

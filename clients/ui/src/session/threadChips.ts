import type { ProjectView } from "../projects/selection.ts";
import { projectThreads, shortProjectSessionId, type ThreadChipState } from "../projects/threadRows.ts";
import type { ProjectSessionRef, ProjectSummary } from "../protocol/projects.ts";
import type { Block, ToolCall } from "./model.ts";
import { toTurns, type Turn } from "./turns.ts";

export interface ThreadChipRef {
    readonly threadId?: string;
    readonly title: string;
    // A started thread whose call has not returned has no id yet; this keeps it showing as running.
    readonly running?: boolean;
    // A start call returned this id before the project lists the thread; it opens by id and shows as running.
    readonly started?: boolean;
    // Set only by the ready notice, which names a listed thread by its title. A tool-call chip never sets it.
    readonly byTitle?: boolean;
}

const MAX_THREAD_ID = 128;

// One chip per thread a coordinator turn starts or messages, in the order it first touches them.
export function threadChips(
    turn: Turn,
    sessionId: string | undefined,
    view: ProjectView | undefined,
    threadTitle?: (threadId: string) => string | undefined,
): readonly ThreadChipRef[] {
    if (sessionId === undefined || view === undefined || view.coordinatorId !== sessionId) return [];
    const chips: ThreadChipRef[] = [];
    const ids = new Set<string>();
    const anonymous = new Set<string>();
    for (const block of turn.work) {
        if (block.kind !== "tools") continue;
        for (const call of block.calls) {
            const chip = chipForCall(call, threadTitle);
            if (chip === undefined) continue;
            if (chip.threadId !== undefined) {
                if (ids.has(chip.threadId)) continue;
                ids.add(chip.threadId);
            } else {
                if (anonymous.has(chip.title)) continue;
                anonymous.add(chip.title);
            }
            chips.push(chip);
        }
    }
    return chips;
}

function chipForCall(call: ToolCall, threadTitle: ((threadId: string) => string | undefined) | undefined): ThreadChipRef | undefined {
    if (call.tool === "start_thread") {
        if (call.state === "failed" || call.state === "withheld") return undefined;
        if (typeof call.args.title !== "string" || call.args.title === "") return undefined;
        const threadId = threadIdFromOutput(call);
        const title = threadId === undefined ? call.args.title : threadTitle?.(threadId) ?? call.args.title;
        return threadId === undefined
            ? { title, ...(call.state === "running" ? { running: true } : {}) }
            : { threadId, title, started: true };
    }
    if (call.tool !== "message_thread" || typeof call.args.thread_id !== "string") return undefined;
    if (call.state === "failed" || call.state === "withheld") return undefined;
    const threadId = call.args.thread_id;
    if (threadId === "" || threadId.length > MAX_THREAD_ID) return undefined;
    const title = threadTitle?.(threadId);
    return { threadId, title: title === undefined || title === "" ? shortProjectSessionId(threadId) : title };
}

// A successful start_thread result is JSON naming the thread it created.
function threadIdFromOutput(call: ToolCall): string | undefined {
    if (call.output === undefined) return undefined;
    try {
        const parsed: unknown = JSON.parse(call.output);
        if (typeof parsed !== "object" || parsed === null) return undefined;
        const id = (parsed as { readonly thread_id?: unknown }).thread_id;
        return typeof id === "string" && id !== "" && id.length <= MAX_THREAD_ID ? id : undefined;
    } catch {
        return undefined;
    }
}

// The thread a chip opens: one the project lists, or a start result that returned an id before it did.
// A message call's id is not trusted on its own, because it can name another project's thread.
// A chip with no id resolves only when it is a by-title notice; a title alone never names a thread.
export function threadChipTarget(
    chip: ThreadChipRef,
    project: ProjectSummary | undefined,
    threadTitle?: (threadId: string) => string | undefined,
): ProjectSessionRef | undefined {
    if (project === undefined) return undefined;
    const threads = projectThreads(project);
    if (chip.threadId !== undefined) {
        const listed = threads.find((thread) => thread.id === chip.threadId);
        if (listed !== undefined) return listed;
        return chip.started === true ? { id: chip.threadId, role: "thread" } : undefined;
    }
    if (chip.byTitle !== true) return undefined;
    return threads.find((thread) => (threadTitle?.(thread.id) ?? shortProjectSessionId(thread.id)) === chip.title);
}

// A chip is clickable when it names a thread the project lists, or a start result names its id.
export function threadChipKnown(chip: ThreadChipRef, view: ProjectView | undefined, threadTitle: ((threadId: string) => string | undefined) | undefined): boolean {
    return view !== undefined && threadChipTarget(chip, view.project, threadTitle) !== undefined;
}

// The thread ids a coordinator transcript starts or messages, for a report reload key.
export function threadChipIds(blocks: readonly Block[], sessionId: string | undefined, view: ProjectView | undefined): readonly string[] {
    if (sessionId === undefined || view === undefined || view.coordinatorId !== sessionId) return [];
    const ids = new Set<string>();
    for (const turn of toTurns(blocks)) {
        for (const chip of threadChips(turn, sessionId, view)) {
            if (chip.threadId !== undefined) ids.add(chip.threadId);
        }
    }
    return [...ids];
}

// The accessible name for a chip: its title and the state the mark shows.
export function threadChipLabel(title: string, state: ThreadChipState): string {
    switch (state) {
        case "running": return `${title}, working`;
        case "needs_you": return `${title}, needs you`;
        case "ready_for_review": return `${title}, ready for review`;
        case "done": return `${title}, done`;
        case "idle": return title;
    }
}

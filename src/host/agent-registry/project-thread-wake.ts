import type { TurnFinishedUpdate } from "../../engine/protocol.ts";
import type { SessionMessageEntry, SessionStore } from "../../store/session-store.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { recordDeliveryAndNotify } from "../delivery-notifier.ts";
import { capProjectContextText, projectContextTitle } from "./project-context-text.ts";
import { takePeerWakeSlot } from "./roster.ts";
import { MAX_PEER_HOP, type RegisteredAgentEntry } from "./support.ts";

// A thread turn that finishes on its own text wakes its coordinator once, after a short pause
// so turns that finish together share one wake.
export const PROJECT_THREAD_WAKE_DEBOUNCE_MS = 250;

// Persisted on the thread session in the project record, beside the coordinator that sent the
// prompt. A host restart keeps it, so the wake still counts the hop the prompt travelled.
const WAKE_HOP_KEY = "wake_hop";

interface WakeHopValue {
    readonly coordinator: string;
    readonly hop: number;
}

interface ProjectThreadRecord {
    readonly sessions: readonly {
        readonly id: string;
        readonly role: "coordinator" | "thread";
        readonly values?: Readonly<Record<string, { readonly value: unknown }>>;
        readonly status?: string;
        readonly summary?: string;
        readonly reported_at?: number;
    }[];
}

interface ProjectLookup {
    readonly project: {
        readonly id: string;
        readonly role: "coordinator" | "thread";
    } | null;
}

export interface ProjectThreadReport {
    readonly status: string;
    readonly summary: string;
}

export function isPersonTurnStart(entry: SessionMessageEntry): boolean {
    const message = entry.message;
    return entry.deliveryId === undefined
        && message.role === "user"
        && message.internal !== true
        && message.approvalUserText === undefined
        && message.contextSource === undefined
        && message.forwardedFrom === undefined
        && message.sourceAgentId === undefined
        && message.arrivedDuringTurn !== true;
}

export function projectThreadFinishedText(input: {
    readonly title: string;
    readonly reply: string;
    readonly report?: ProjectThreadReport;
}): string {
    const lines = [`Thread "${input.title}" finished its turn.`];
    if (input.report !== undefined) {
        lines.push(`Report: ${input.report.status}, ${input.report.summary}`);
    }
    lines.push(
        "Reply:",
        capProjectContextText(input.reply, input.title),
        "",
        "Tell the person in a sentence or two what this thread did",
        "and what comes next, if anything.",
    );
    return lines.join("\n");
}

export function projectThreadStoppedText(title: string, detail: string | undefined): string {
    const message = detail === undefined || detail.trim() === ""
        ? "the turn did not finish"
        : capProjectContextText(detail.trim(), title);
    return `Thread "${title}" stopped with an error: ${message}\n`
        + "Tell the person, and say whether you will retry.";
}

export function projectThreadAbortedText(title: string): string {
    return `Thread "${title}" was stopped before it finished.\n`
        + "Tell the person in a sentence. Do not restart it\n"
        + "unless they ask.";
}

// Stored before the prompt is sent, so a turn that finishes at once reads the hop its prompt carried.
export async function rememberProjectThreadHop(
    reg: AgentRegistry,
    projectId: string,
    threadId: string,
    coordinatorId: string,
    hop: number,
): Promise<void> {
    await reg.options.projectRequest?.("set-values", {
        project_id: projectId,
        session_id: threadId,
        set: {
            [WAKE_HOP_KEY]: {
                value: { coordinator: coordinatorId, hop },
                by: "coordinator",
            },
        },
    }, new AbortController().signal);
}

// One entry per coordinator whose wake is waiting out the debounce. A kill inside the window
// loses only the trigger: the reports are already in the coordinator's session.
const wakeTimers = new WeakMap<AgentRegistry, Map<string, ReturnType<typeof setTimeout>>>();

// Called from the registry's turn-end listener for an interactive session, with the head read at
// the moment the turn ended.
export function onProjectThreadTurnFinished(
    reg: AgentRegistry,
    store: SessionStore,
    update: TurnFinishedUpdate,
    headId: string | null,
): void {
    if (headId === null) return;
    track(reg, handleTurnFinished(reg, store, update, headId));
}

async function handleTurnFinished(
    reg: AgentRegistry,
    store: SessionStore,
    update: TurnFinishedUpdate,
    headId: string,
): Promise<void> {
    const start = await store.turnStartAncestor(headId);
    if (start === undefined || start.deliveryId !== undefined) return;
    // start_thread forwards the person's message ahead of the brief, so the coordinator's prompt is
    // usually the second user message of the turn; a person's own turn carries none.
    const prompt = await coordinatorPrompt(store, start.id, headId);
    if (prompt === undefined) return;
    const coordinatorId = (prompt.message as { sourceAgentId?: string }).sourceAgentId;
    if (coordinatorId === undefined) return;
    if (coordinatorId === store.header.id) return;
    const project = await projectRecord(reg, store.header.id);
    if (project === undefined) return;
    const coordinator = project.sessions.find((session) => session.id === coordinatorId && session.role === "coordinator");
    if (coordinator === undefined) return;
    const title = projectContextTitle(store.name(), store.header.id);
    const content = update.outcome === undefined
        ? await finishedText(store, headId, title, turnReport(project, store.header.id, start.timestamp))
        : update.outcome === "aborted"
            ? projectThreadAbortedText(title)
            : projectThreadStoppedText(title, update.error);
    if (content === undefined) return;
    const entry = await wakeTarget(reg, coordinatorId);
    if (entry === undefined) {
        log(reg, "project_thread_wake_unavailable", coordinatorId, "The coordinator could not be opened.");
        return;
    }
    const hop = storedHop(project, store.header.id, coordinatorId);
    let recorded;
    try {
        recorded = await recordDeliveryAndNotify(entry.store, entry.events, {
            id: `project-thread:${store.header.id}:${headId}`,
            sourceAgentId: store.header.id,
            content,
            kind: "completion",
            sourceKind: "project_thread",
            hop,
        });
    } catch (error) {
        // The other threads' reports travel on their own turn-end handler.
        log(reg, "project_thread_delivery_failed", store.header.id, errorText(error));
        return;
    }
    // A repeat id is already delivered. Above the hop limit the report waits in the store for the next turn.
    if (!recorded || hop > MAX_PEER_HOP) return;
    scheduleWake(reg, coordinatorId);
}

async function coordinatorPrompt(
    store: SessionStore,
    startId: string,
    headId: string,
): Promise<SessionMessageEntry | undefined> {
    const entries: SessionMessageEntry[] = [];
    for await (const entry of store.walkMessageAncestors(headId)) {
        entries.push(entry);
        if (entry.id === startId) break;
    }
    return entries.reverse().find((entry) => entry.message.role === "user"
        && entry.message.sourceAgentId !== undefined
        && entry.deliveryId === undefined);
}

async function finishedText(
    store: SessionStore,
    headId: string,
    title: string,
    report: ProjectThreadReport | undefined,
): Promise<string | undefined> {
    const reply = await lastAssistantText(store, headId);
    if (reply === undefined || reply.length === 0) return undefined;
    return projectThreadFinishedText({ title, reply, ...(report === undefined ? {} : { report }) });
}

// A report filed before this turn started was already carried by an earlier wake.
function turnReport(record: ProjectThreadRecord, threadId: string, turnStartedAt: string): ProjectThreadReport | undefined {
    const session = record.sessions.find((candidate) => candidate.id === threadId);
    if (session?.status === undefined || session.summary === undefined || session.reported_at === undefined) return undefined;
    const started = Date.parse(turnStartedAt);
    if (!Number.isFinite(started) || session.reported_at < started) return undefined;
    return { status: session.status, summary: session.summary };
}

async function lastAssistantText(store: SessionStore, headId: string): Promise<string | undefined> {
    for await (const entry of store.walkMessageAncestors(headId)) {
        if (entry.message.role === "assistant") {
            return entry.message.content
                .filter((block) => block.type === "text")
                .map((block) => block.text)
                .join("\n")
                .trim();
        }
    }
    return undefined;
}

async function projectRecord(reg: AgentRegistry, threadId: string): Promise<ProjectThreadRecord | undefined> {
    const request = reg.options.projectRequest;
    if (request === undefined) return undefined;
    const signal = new AbortController().signal;
    let lookup: ProjectLookup;
    try {
        lookup = await request("for-session", { session_id: threadId }, signal) as unknown as ProjectLookup;
    } catch {
        return undefined;
    }
    const project = lookup.project;
    if (project === null || project === undefined || project.role !== "thread") return undefined;
    try {
        return await request("get", { id: project.id }, signal) as unknown as ProjectThreadRecord;
    } catch {
        return undefined;
    }
}

function storedHop(record: ProjectThreadRecord, threadId: string, coordinatorId: string): number {
    const value = record.sessions.find((session) => session.id === threadId)?.values?.[WAKE_HOP_KEY]?.value;
    if (typeof value !== "object" || value === null) return 1;
    const hop = value as Partial<WakeHopValue>;
    return hop.coordinator === coordinatorId
        && Number.isSafeInteger(hop.hop)
        && (hop.hop as number) >= 1
        && (hop.hop as number) <= 1_000
        ? hop.hop as number
        : 1;
}

function scheduleWake(reg: AgentRegistry, coordinatorId: string): void {
    let timers = wakeTimers.get(reg);
    if (timers === undefined) {
        timers = new Map();
        wakeTimers.set(reg, timers);
    }
    if (timers.has(coordinatorId)) return;
    const timer = setTimeout(() => {
        timers.delete(coordinatorId);
        track(reg, deliverWake(reg, coordinatorId));
    }, PROJECT_THREAD_WAKE_DEBOUNCE_MS);
    timer.unref?.();
    timers.set(coordinatorId, timer);
}

async function deliverWake(reg: AgentRegistry, coordinatorId: string): Promise<void> {
    const entry = await wakeTarget(reg, coordinatorId);
    if (entry === undefined) {
        log(reg, "project_thread_wake_unavailable", coordinatorId, "The coordinator could not be opened.");
        return;
    }
    if (entry.agent.closed || entry.agent.failed === true) return;
    // Taken only for a wake that will start a turn; a report held back waits for the next turn.
    try {
        if (!takePeerWakeSlot(reg, coordinatorId)) return;
        entry.peerHop = pendingHop(entry.store);
        entry.agent.triggerDeliveryTurn();
    } catch {
        // The coordinator closed between the check and the wake.
    }
}

// The next turn counts every report still waiting, including ones an earlier limit held back.
function pendingHop(store: SessionStore): number {
    let hop = Number.POSITIVE_INFINITY;
    for (const delivery of store.pendingDeliveries()) {
        if (delivery.sourceKind !== "project_thread") continue;
        hop = Math.min(hop, delivery.hop ?? 1);
    }
    return Number.isFinite(hop) ? hop : 1;
}

async function wakeTarget(
    reg: AgentRegistry,
    coordinatorId: string,
): Promise<RegisteredAgentEntry | undefined> {
    const local = reg.agents.get(coordinatorId);
    if (local !== undefined && !local.agent.closed && local.agent.failed !== true) return local;
    if (reg.storedPeers === undefined) return undefined;
    let resumed = false;
    await reg.storedPeers.withTarget(coordinatorId, async (summary, resume) => {
        if (summary === undefined) return;
        await resume();
        resumed = true;
    });
    if (!resumed) return undefined;
    const entry = reg.agents.get(coordinatorId);
    return entry === undefined || entry.agent.closed || entry.agent.failed === true
        ? undefined
        : entry;
}

function track(reg: AgentRegistry, work: Promise<void>): void {
    reg.trackDelivery(work.catch((error: unknown) => {
        log(reg, "project_thread_wake_failed", "coordinator", errorText(error));
    }));
}

function log(reg: AgentRegistry, type: string, sessionId: string, message: string): void {
    try {
        reg.options.hostLog?.({ type, level: "warn", session_id: sessionId, message });
    } catch {
    }
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

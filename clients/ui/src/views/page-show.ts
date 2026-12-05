import { pageFramePath } from "../pagepane/resolve-request.ts";

const WAIT_MS = 15_000;
const MAX_WAITING = 128;

export type PageShowQuery = Readonly<Record<string, string>>;

interface ShowRequest {
    readonly id: string;
    readonly path: string;
    readonly query: PageShowQuery;
    readonly tab?: string;
    readonly valid?: () => boolean;
    readonly history: boolean;
    readonly resolve: (shown: boolean) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

// A frame that can take requests now: its page answered the handshake.
type Deliver = (id: string, query: PageShowQuery, history: boolean) => Promise<boolean>;

interface ListeningFrame {
    readonly path: string;
    readonly tab?: string;
    readonly deliver: Deliver;
    active: boolean;
    busy: boolean;
    replay?: DurableTarget;
}

interface DurableTarget {
    readonly query: PageShowQuery;
}

const waiting: ShowRequest[] = [];
const frames = new Map<string, Set<ListeningFrame>>();
const durable = new Map<string, Map<string, DurableTarget>>();

function runDelivery(frame: ListeningFrame, id: string, query: PageShowQuery, history: boolean, finish: (shown: boolean) => void): void {
    frame.busy = true;
    let delivered: Promise<boolean>;
    try {
        delivered = frame.deliver(id, query, history);
    } catch {
        delivered = Promise.resolve(false);
    }
    void delivered.then(finish, () => finish(false)).finally(() => {
        frame.busy = false;
        pump(frame);
    });
}

function pump(frame: ListeningFrame): void {
    if (!frame.active || frame.busy) return;
    while (true) {
        const at = waiting.findIndex((request) => request.path === frame.path && (request.tab === undefined || request.tab === frame.tab));
        if (at < 0) break;
        const [request] = waiting.splice(at, 1);
        clearTimeout(request!.timer);
        let valid = true;
        try { valid = request!.valid?.() ?? true; } catch { valid = false; }
        if (!valid) {
            request!.resolve(false);
            continue;
        }
        runDelivery(frame, request!.id, request!.query, request!.history, request!.resolve);
        return;
    }
    const target = frame.replay;
    frame.replay = undefined;
    if (target !== undefined && frame.tab !== undefined && durable.get(frame.path)?.get(frame.tab) === target) {
        runDelivery(frame, crypto.randomUUID(), target.query, false, () => {});
    }
}

function replay(frame: ListeningFrame, target: DurableTarget): void {
    frame.replay = target;
    if (frame.busy) return;
    frame.replay = undefined;
    runDelivery(frame, crypto.randomUUID(), target.query, false, () => {});
}

// Asks a page to show something. A page already listening gets it now; otherwise the first one
// of that path to connect within the wait gets it, so the caller can open the page and then ask.
// history marks a return through Back or Forward to a place the page recorded.
export function requestPageShow(path: string, query: PageShowQuery, tab?: string, signal?: AbortSignal, valid?: () => boolean, history = false): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const framePath = pageFramePath(path);
    const listening = frames.get(framePath);
    const selected = listening === undefined ? undefined : [...listening].reverse().find((frame) => tab === undefined || frame.tab === tab);
    if (waiting.length >= MAX_WAITING) return Promise.resolve(false);
    return new Promise((resolve) => {
        const id = crypto.randomUUID();
        const finish = (shown: boolean): void => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            resolve(shown);
        };
        const abort = (): void => {
            const at = waiting.findIndex((request) => request.id === id);
            if (at >= 0) waiting.splice(at, 1);
            finish(false);
        };
        const timer = setTimeout(abort, WAIT_MS);
        signal?.addEventListener("abort", abort, { once: true });
        const request: ShowRequest = { id, path: framePath, query, ...(tab === undefined ? {} : { tab }), ...(valid === undefined ? {} : { valid }), history, resolve: finish, timer };
        waiting.push(request);
        if (selected !== undefined) pump(selected);
    });
}

export function keepPageShowing(path: string, query: PageShowQuery, tab: string): () => void {
    const framePath = pageFramePath(path);
    let targets = durable.get(framePath);
    if (targets === undefined) {
        targets = new Map();
        durable.set(framePath, targets);
    }
    const target: DurableTarget = { query };
    targets.set(tab, target);
    const frame = [...(frames.get(framePath) ?? [])].reverse().find((candidate) => candidate.tab === tab);
    if (frame !== undefined) replay(frame, target);
    return () => {
        if (targets.get(tab) !== target) return;
        targets.delete(tab);
        if (targets.size === 0 && durable.get(framePath) === targets) durable.delete(framePath);
    };
}

export function showKeptPage(path: string, tab: string): void {
    const framePath = pageFramePath(path);
    const target = durable.get(framePath)?.get(tab);
    if (target === undefined) return;
    const frame = [...(frames.get(framePath) ?? [])].reverse().find((candidate) => candidate.tab === tab);
    if (frame !== undefined) replay(frame, target);
}

export function pageListening(path: string): boolean {
    return (frames.get(pageFramePath(path))?.size ?? 0) > 0;
}

export function listenForPageShow(path: string, deliver: Deliver, tab?: string): () => void {
    const framePath = pageFramePath(path);
    let listening = frames.get(framePath);
    if (listening === undefined) {
        listening = new Set();
        frames.set(framePath, listening);
    }
    const frame: ListeningFrame = { path: framePath, deliver, active: true, busy: false, ...(tab === undefined ? {} : { tab }) };
    listening.add(frame);
    const target = tab === undefined ? undefined : durable.get(framePath)?.get(tab);
    if (target !== undefined) replay(frame, target);
    else pump(frame);
    return () => {
        frame.active = false;
        listening.delete(frame);
        if (listening.size === 0 && frames.get(framePath) === listening) frames.delete(framePath);
        else for (const remaining of [...listening].reverse()) pump(remaining);
    };
}

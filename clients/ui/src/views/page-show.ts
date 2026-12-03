import { pageFramePath } from "../pagepane/resolve-request.ts";

const WAIT_MS = 15_000;

export type PageShowQuery = Readonly<Record<string, string>>;

interface ShowRequest {
    readonly id: string;
    readonly path: string;
    readonly query: PageShowQuery;
    readonly resolve: (shown: boolean) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

// A frame that can take requests now: its page answered the handshake.
type Deliver = (id: string, query: PageShowQuery) => Promise<boolean>;

const waiting: ShowRequest[] = [];
const frames = new Map<string, Set<Deliver>>();

function hand(request: ShowRequest, deliver: Deliver): void {
    clearTimeout(request.timer);
    deliver(request.id, request.query).then(request.resolve, () => request.resolve(false));
}

// Asks a page to show something. A page already listening gets it now; otherwise the first one
// of that path to connect within the wait gets it, so the caller can open the page and then ask.
export function requestPageShow(path: string, query: PageShowQuery): Promise<boolean> {
    const framePath = pageFramePath(path);
    return new Promise((resolve) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
            const at = waiting.findIndex((request) => request.id === id);
            if (at >= 0) waiting.splice(at, 1);
            resolve(false);
        }, WAIT_MS);
        const request: ShowRequest = { id, path: framePath, query, resolve, timer };
        const listening = frames.get(framePath);
        const first = listening === undefined ? undefined : [...listening].at(-1);
        if (first !== undefined) hand(request, first);
        else waiting.push(request);
    });
}

export function pageListening(path: string): boolean {
    return (frames.get(pageFramePath(path))?.size ?? 0) > 0;
}

export function listenForPageShow(path: string, deliver: Deliver): () => void {
    const framePath = pageFramePath(path);
    let listening = frames.get(framePath);
    if (listening === undefined) {
        listening = new Set();
        frames.set(framePath, listening);
    }
    listening.add(deliver);
    for (let at = waiting.length - 1; at >= 0; at--) {
        const request = waiting[at]!;
        if (request.path !== framePath) continue;
        waiting.splice(at, 1);
        hand(request, deliver);
    }
    return () => {
        listening.delete(deliver);
        if (listening.size === 0) frames.delete(framePath);
    };
}

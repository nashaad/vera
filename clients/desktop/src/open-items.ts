import { plainOpenItemMessage, type OpenItemAnswer } from "../../../src/host/open-items.ts";
import { OpenItemsUnsupportedError } from "../../../src/host/receive-open-items-client.ts";
import { readOpenTarget, type OpenTarget } from "../../../src/open-target.ts";
import type { DesktopEvent } from "../../ui/src/protocol/bridge.ts";
import type { OpenItemLookup } from "./find-open-item.ts";

export interface OpenItemsReceiver {
    close(): void;
}

export interface OpenItemRequestsOptions {
    readonly find: (socketPath: string, target: OpenTarget) => Promise<OpenItemLookup>;
    readonly send: (event: DesktopEvent) => void;
    readonly bringForward: () => void;
    readonly receive: (
        socketPath: string,
        onRequest: (target: OpenTarget) => Promise<OpenItemAnswer>,
        onClose: () => void,
    ) => Promise<OpenItemsReceiver>;
    // Covers the lookup and the wait for the page. Shorter than the host's own wait.
    readonly requestWaitMs?: number;
    readonly restartDelayMs?: number;
}

type FoundItem = Extract<OpenItemLookup, { readonly found: true }>;

interface Waiter {
    readonly ready: () => boolean;
    readonly finish: (reached: boolean) => void;
}

const REQUEST_WAIT_MS = 10_000;
const RESTART_DELAY_MS = 1_000;
const DID_NOT_ANSWER = "The Vera window did not answer.";
const QUITTING = "Vera is quitting.";
const HOST_STOPPED = "The host is not running.";
const NOT_A_LINK = "This link does not name a task, note or chat.";
const LINK_START = "vera://";

// Opens the items other programs ask for: host requests from `vera open` and links from other apps.
export class OpenItemRequests {
    private socketPath: string | undefined;
    private receiver: OpenItemsReceiver | undefined;
    private pageIsReady = false;
    private hostIsStopped = false;
    private closed = false;
    private generation = 0;
    private restartTimer: ReturnType<typeof setTimeout> | undefined;
    private linkTurn = 0;
    private readonly waiters = new Set<Waiter>();

    constructor(private readonly options: OpenItemRequestsOptions) {}

    connect(socketPath: string): void {
        if (this.closed) return;
        this.disconnect();
        this.socketPath = socketPath;
        this.startReceiver(this.generation, socketPath);
        this.notify();
    }

    // The window lost its host or could not start one. A link says so, and opens once a host is back.
    hostStopped(): void {
        this.disconnect();
        this.hostIsStopped = true;
    }

    disconnect(): void {
        this.generation += 1;
        this.hostIsStopped = false;
        this.socketPath = undefined;
        clearTimeout(this.restartTimer);
        this.restartTimer = undefined;
        this.receiver?.close();
        this.receiver = undefined;
    }

    pageReady(): void {
        if (this.closed) return;
        this.pageIsReady = true;
        this.notify();
    }

    pageGone(): void {
        this.pageIsReady = false;
    }

    // Only the newest link that is still waiting opens; an older one is dropped without a word.
    async openLink(text: string): Promise<void> {
        const turn = ++this.linkTurn;
        const target = readLink(text);
        if (target === undefined) {
            if (await this.readyFor(turn, this.pageReadyNow)) this.sendFailure(NOT_A_LINK);
            return;
        }
        if (this.hostIsStopped && this.pageIsReady) this.sendFailure(HOST_STOPPED);
        if (!(await this.readyFor(turn, this.hostAndPageReady))) return;
        const socketPath = this.socketPath;
        if (socketPath === undefined) return;
        const lookup = await this.options.find(socketPath, target);
        if (turn !== this.linkTurn) return;
        if (!lookup.found) {
            if (await this.readyFor(turn, this.pageReadyNow)) this.sendFailure(lookup.message);
            return;
        }
        await this.openFound(target, lookup, undefined, () => turn === this.linkTurn);
    }

    close(): void {
        this.closed = true;
        this.linkTurn += 1;
        this.disconnect();
        this.notify();
    }

    private readonly pageReadyNow = (): boolean => this.pageIsReady;

    private readonly hostAndPageReady = (): boolean => this.socketPath !== undefined && this.pageIsReady;

    private startReceiver(generation: number, socketPath: string): void {
        const onRequest = (target: OpenTarget): Promise<OpenItemAnswer> => this.answerHostRequest(target);
        const restart = (): void => this.restartReceiver(generation, socketPath);
        this.options.receive(socketPath, onRequest, restart).then((receiver) => {
            if (generation !== this.generation) {
                receiver.close();
                return;
            }
            this.receiver = receiver;
        }, (error: unknown) => {
            if (!(error instanceof OpenItemsUnsupportedError)) restart();
        });
    }

    // Keeps trying until disconnect(), so a host that restarts between two of the window's requests is found again.
    private restartReceiver(generation: number, socketPath: string): void {
        if (generation !== this.generation) return;
        this.receiver = undefined;
        this.restartTimer = setTimeout(() => this.startReceiver(generation, socketPath), this.options.restartDelayMs ?? RESTART_DELAY_MS);
    }

    private async answerHostRequest(target: OpenTarget): Promise<OpenItemAnswer> {
        const socketPath = this.socketPath;
        if (socketPath === undefined) return { status: "failed", message: HOST_STOPPED };
        const deadline = Date.now() + (this.options.requestWaitMs ?? REQUEST_WAIT_MS);
        const lookup = await this.options.find(socketPath, target);
        if (!lookup.found) return { status: "failed", message: lookup.message };
        const outcome = await this.openFound(target, lookup, deadline, () => !this.closed);
        return outcome ?? { status: "failed", message: this.closed ? QUITTING : DID_NOT_ANSWER };
    }

    // Waits for the page, brings the app forward, then tells the page. Undefined when no longer wanted.
    private async openFound(
        target: OpenTarget,
        found: FoundItem,
        deadline: number | undefined,
        current: () => boolean,
    ): Promise<OpenItemAnswer | undefined> {
        while (current()) {
            const remaining = deadline === undefined ? undefined : deadline - Date.now();
            if (remaining !== undefined && remaining <= 0) return { status: "failed", message: DID_NOT_ANSWER };
            const reached = await this.waitFor(this.pageReadyNow, remaining);
            if (!reached) return { status: "failed", message: this.closed ? QUITTING : DID_NOT_ANSWER };
            // The page can reload between the wait and this line; then the wait starts again.
            if (!this.pageIsReady) continue;
            if (!current()) return undefined;
            this.options.bringForward();
            this.options.send({
                type: "open_item",
                target,
                title: found.title,
                ...(found.workspace === undefined ? {} : { workspace: found.workspace }),
                ...(found.chat === undefined ? {} : { chat: found.chat }),
            });
            return { status: "opened" };
        }
        return undefined;
    }

    private sendFailure(message: string): void {
        this.options.bringForward();
        this.options.send({ type: "open_item_failed", message: plainOpenItemMessage(message) });
    }

    // True once `ready` holds and this link is still the newest. The state is checked again after each wait.
    private async readyFor(turn: number, ready: () => boolean): Promise<boolean> {
        while (turn === this.linkTurn) {
            if (!(await this.waitFor(ready))) return false;
            if (ready()) return turn === this.linkTurn;
        }
        return false;
    }

    private waitFor(ready: () => boolean, limitMs?: number): Promise<boolean> {
        if (this.closed) return Promise.resolve(false);
        if (ready()) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
            const finish = (reached: boolean): void => {
                clearTimeout(timer);
                this.waiters.delete(waiter);
                resolve(reached);
            };
            const waiter: Waiter = { ready, finish };
            const timer = limitMs === undefined ? undefined : setTimeout(() => finish(false), Math.max(0, limitMs));
            this.waiters.add(waiter);
        });
    }

    private notify(): void {
        for (const waiter of [...this.waiters]) {
            if (this.closed) waiter.finish(false);
            else if (waiter.ready()) waiter.finish(true);
        }
    }
}

function readLink(text: string): OpenTarget | undefined {
    return text.startsWith(LINK_START) ? readOpenTarget(text) : undefined;
}

import type { NotesApi } from "./api.ts";

export const WATCH_INTERVAL_MS = 3000;

// Polls the library's change counter only while the page is on screen.
export class LibraryWatch {
    private timer: ReturnType<typeof setInterval> | undefined;
    private version: number | undefined;
    private inView = true;
    private busy = false;
    private stopped = false;
    private readonly observer: { observe(target: Element): void; disconnect(): void } | undefined;
    private readonly onVisibility = (): void => this.sync();

    constructor(
        private readonly api: NotesApi,
        target: Element,
        private readonly changed: () => void,
        private readonly every = WATCH_INTERVAL_MS,
    ) {
        document.addEventListener("visibilitychange", this.onVisibility);
        if (typeof IntersectionObserver === "function") {
            this.observer = new IntersectionObserver(entries => {
                this.inView = entries.some(entry => entry.isIntersecting);
                this.sync();
            });
            this.observer.observe(target);
        }
        this.sync();
    }

    stop(): void {
        this.stopped = true;
        this.observer?.disconnect();
        document.removeEventListener("visibilitychange", this.onVisibility);
        this.halt();
    }

    private sync(): void {
        if (this.stopped) return;
        const shown = this.inView && document.visibilityState !== "hidden";
        if (!shown) {
            this.halt();
            return;
        }
        if (this.timer !== undefined) return;
        this.timer = setInterval(() => void this.check(), this.every);
        void this.check();
    }

    private halt(): void {
        if (this.timer !== undefined) clearInterval(this.timer);
        this.timer = undefined;
    }

    private async check(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            const next = await this.api.library<number>("marker");
            if (this.stopped) return;
            const moved = this.version !== undefined && next !== this.version;
            this.version = next;
            if (moved) this.changed();
        } catch {
            // A failed poll is retried on the next tick.
        } finally {
            this.busy = false;
        }
    }
}

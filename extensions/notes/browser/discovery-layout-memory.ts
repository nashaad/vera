import type { NotesApi } from "./api.ts";
import { DEFAULT_DISCOVERY_LAYOUT, type DiscoveryLayout } from "../discovery-layout-values.ts";

const SAVE_DELAY_MS = 300;

// Holds the Discovery layout, and saves a change once the edits settle.
export class DiscoveryLayoutMemory {
    private layout: DiscoveryLayout = { ...DEFAULT_DISCOVERY_LAYOUT };
    private timer: ReturnType<typeof setTimeout> | undefined;
    private pending = false;
    private inFlight = 0;
    private changes = 0;
    private readonly leave = (): void => this.flush(true);

    constructor(private readonly api: NotesApi, private readonly report: (error: unknown) => void) {
        window.addEventListener("pagehide", this.leave);
    }

    get current(): DiscoveryLayout {
        return this.layout;
    }

    get version(): number {
        return this.changes;
    }

    // A read started at version `since` is stale once a change came after it or a save is still owed.
    changedSince(since: number): boolean {
        return this.changes !== since || this.pending || this.inFlight > 0;
    }

    // Records a change that is not part of the layout, such as the Notes view.
    touch(): void {
        this.changes++;
    }

    // Takes a value read from the server without saving it back.
    adopt(layout: DiscoveryLayout): void {
        this.layout = layout;
    }

    update(change: Partial<DiscoveryLayout>): void {
        this.layout = { ...this.layout, ...change };
        this.touch();
        this.pending = true;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(false), SAVE_DELAY_MS);
    }

    flush(keepalive: boolean): void {
        if (!this.pending) return;
        clearTimeout(this.timer);
        this.pending = false;
        this.inFlight++;
        this.api.setDiscoveryLayout(this.layout, keepalive)
            .catch(error => this.report(error))
            .finally(() => { this.inFlight--; });
    }

    stop(): void {
        window.removeEventListener("pagehide", this.leave);
        this.flush(false);
    }
}

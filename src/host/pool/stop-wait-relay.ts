import type { StopWaitEvent, StopWaitObserver } from "../stop-when-idle.ts";

export class StopWaitRelay {
    private current: Extract<StopWaitEvent, { type: "wait" }> | undefined;
    private hostLost = false;
    private readonly observers = new Set<StopWaitObserver>();

    observe(observer: StopWaitObserver): () => void {
        this.observers.add(observer);
        for (const event of this.replayEvents()) {
            try { void Promise.resolve(observer(event)).catch(() => {}); } catch {}
        }
        return () => { this.observers.delete(observer); };
    }

    async publish(event: StopWaitEvent): Promise<void> {
        if (event.type === "wait") this.current = event;
        else if (event.type === "wait_cleared") this.current = undefined;
        else if (event.type === "host_lost") this.hostLost = true;
        else if (event.type === "host_restored") {
            if (!this.hostLost) return;
            this.hostLost = false;
        }
        await Promise.all([...this.observers].map(async (observer) => {
            try { await observer(event); } catch {}
        }));
    }

    async abandon(): Promise<void> {
        if (this.current !== undefined) await this.publish({ type: "wait_cleared", reason: "abandoned" });
    }

    private replayEvents(): StopWaitEvent[] {
        const events: StopWaitEvent[] = [];
        if (this.hostLost) events.push({ type: "host_lost" });
        if (this.current !== undefined) events.push(this.current);
        return events;
    }
}

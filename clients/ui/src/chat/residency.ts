import { chatPane, type ChatPane } from "../protocol/panes.ts";

export const CHAT_RESIDENT_LIMIT = 6;
export const CHAT_IDLE_RELEASE_MS = 10 * 60 * 1_000;

export type ChatWatchPane = "main" | ChatPane;

export interface ChatResidencyTab {
    readonly id: string;
    readonly visible: boolean;
    readonly preferMain?: boolean;
}

export interface ReleasedChatLease {
    readonly id: string;
    readonly pane: ChatWatchPane;
    readonly reason: "closed" | "idle" | "pressure";
}

export interface ChatResidencyUpdate {
    readonly panes: ReadonlyMap<string, ChatWatchPane>;
    readonly released: readonly ReleasedChatLease[];
    readonly unavailable: readonly string[];
    readonly nextExpiry: number | undefined;
}

interface Lease {
    readonly pane: ChatWatchPane;
    hiddenAt: number | undefined;
}

// Only resident tabs have leases. A tab which has never been visible needs none.
export class ChatResidency {
    private readonly leases = new Map<string, Lease>();
    private readonly panes: readonly ChatWatchPane[];

    constructor(
        private readonly idleMs = CHAT_IDLE_RELEASE_MS,
        panes: readonly ChatWatchPane[] = ["main", ...Array.from({ length: CHAT_RESIDENT_LIMIT - 1 }, (_, slot) => chatPane(slot))],
    ) {
        if (!Number.isFinite(idleMs) || idleMs < 0 || new Set(panes).size !== panes.length) {
            throw new Error("Invalid chat residency configuration");
        }
        this.panes = [...panes];
    }

    update(tabs: readonly ChatResidencyTab[], now: number): ChatResidencyUpdate {
        if (!Number.isFinite(now)) throw new Error("Invalid chat residency time");
        const open = new Map(tabs.map((tab) => [tab.id, tab]));
        if (open.size !== tabs.length) throw new Error("Duplicate chat tab");
        const released: ReleasedChatLease[] = [];
        const release = (id: string, lease: Lease, reason: ReleasedChatLease["reason"]): void => {
            this.leases.delete(id);
            released.push({ id, pane: lease.pane, reason });
        };

        for (const [id, lease] of this.leases) {
            const tab = open.get(id);
            if (tab === undefined) {
                release(id, lease, "closed");
            } else if (tab.visible) {
                lease.hiddenAt = undefined;
            } else {
                lease.hiddenAt ??= now;
                if (now - lease.hiddenAt >= this.idleMs) release(id, lease, "idle");
            }
        }

        const unavailable: string[] = [];
        for (const tab of tabs) {
            if (!tab.visible || this.leases.has(tab.id)) continue;
            const used = new Set([...this.leases.values()].map((lease) => lease.pane));
            let pane = tab.preferMain && this.panes.includes("main") && !used.has("main")
                ? "main" : this.panes.find((candidate) => candidate !== "main" && !used.has(candidate))
                    ?? this.panes.find((candidate) => !used.has(candidate));
            if (pane === undefined) {
                let oldest: { id: string; lease: Lease } | undefined;
                for (const [id, lease] of this.leases) {
                    if (lease.hiddenAt === undefined) continue;
                    if (oldest === undefined || lease.hiddenAt < oldest.lease.hiddenAt!) oldest = { id, lease };
                }
                if (oldest !== undefined) {
                    pane = oldest.lease.pane;
                    release(oldest.id, oldest.lease, "pressure");
                }
            }
            if (pane === undefined) unavailable.push(tab.id);
            else this.leases.set(tab.id, { pane, hiddenAt: undefined });
        }

        let nextExpiry: number | undefined;
        const panes = new Map<string, ChatWatchPane>();
        for (const [id, lease] of this.leases) {
            panes.set(id, lease.pane);
            if (lease.hiddenAt !== undefined) {
                const expiry = lease.hiddenAt + this.idleMs;
                nextExpiry = nextExpiry === undefined ? expiry : Math.min(nextExpiry, expiry);
            }
        }
        return { panes, released, unavailable, nextExpiry };
    }
}

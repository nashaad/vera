interface GateFrame {
    readonly detached: boolean;
    readonly url: string;
    readonly processId: number;
    readonly routingId: number;
    readonly parent: GateFrame | null;
}

function id(frame: GateFrame): string {
    return `${frame.processId}:${frame.routingId}`;
}

export class PageServerGate {
    private online = false;
    private unknownFrames = false;
    private home: string | undefined;
    private origin: string | undefined;
    private readonly old = new Map<string, string>();
    private readonly blocked = new Set<string>();

    suspend(frames: readonly GateFrame[] | undefined): void {
        this.online = false;
        if (frames === undefined) { this.unknownFrames = true; return; }
        for (const frame of frames) {
            if (!frame.detached && !this.old.has(id(frame))) this.old.set(id(frame), frame.url);
        }
    }

    restore(home: string, url: string, pages: readonly string[], complete = true): boolean {
        if (!complete && (this.unknownFrames || this.old.size > 0 || this.blocked.size > 0)) return false;
        const origin = new URL(url).origin;
        for (const [frame, address] of this.old) {
            if (this.home !== undefined && (this.home !== home || this.origin !== origin)) {
                this.blocked.add(frame);
                continue;
            }
            try {
                const path = new URL(address).pathname;
                if (path.startsWith("/x/") && !pages.includes(path)) this.blocked.add(frame);
            } catch {}
        }
        this.old.clear();
        this.home = home;
        this.origin = origin;
        this.online = true;
        return true;
    }

    blocks(frame: GateFrame | null | undefined, main: GateFrame | undefined, frames: readonly GateFrame[]): boolean {
        const live = new Set(frames.filter((item) => !item.detached).map(id));
        for (const item of this.blocked) if (!live.has(item)) this.blocked.delete(item);
        if (frame == null || main === undefined) return !this.online || this.unknownFrames || this.blocked.size > 0;
        try {
            let current: GateFrame | null = frame;
            while (current !== null) {
                if (current.detached) return true;
                const key = id(current);
                if (this.blocked.has(key)) return true;
                if (key === id(main)) return (!this.online || this.unknownFrames) && id(frame) !== key;
                current = current.parent;
            }
        } catch {
            return true;
        }
        return true;
    }
}

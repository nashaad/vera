import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { TaskProcess } from "./tasks/runner.ts";

interface FrameIdentity {
    identity: string;
    generation: number;
    documentGeneration: number;
}
interface Bounds { x: number; y: number; width: number; height: number }
interface Gesture { time: number; kind: "mouse" | "keyboard"; x?: number; y?: number }
interface Ticket {
    owner: object;
    frameName: string;
    pagePath: string;
    frame: FrameIdentity;
    target: string;
    expires: number;
    controller: AbortController;
    temporaryPath?: string;
    started: boolean;
    timer: ReturnType<typeof setTimeout>;
}
interface SaveDependencies {
    verify(owner: object, frameName: string, pagePath: string): FrameIdentity | undefined;
    origin(): string | undefined;
    choose(name: string): Promise<string | undefined>;
    workerRunning(): boolean;
    run(task: { url: string; temporaryPath: string }, options: { signal: AbortSignal; onExit(): void }): Promise<{ ok: true; bytes: number } | { ok: false; reason: string }>;
}
const TTL = 5 * 60_000;
const LIMIT = 16;
const fail = (): never => { throw new Error("This file could not be saved."); };

export class PageServerSaveWorker<Task> {
    private current: TaskProcess<Task> | undefined;

    constructor(private readonly startProcess: () => TaskProcess<Task>) {}

    get running(): boolean { return this.current !== undefined; }

    start(): TaskProcess<Task> {
        if (this.current !== undefined) return fail();
        const child = this.startProcess();
        this.current = child;
        child.onExit(() => {
            if (this.current === child) this.current = undefined;
        });
        return child;
    }
}

function same(a: FrameIdentity | undefined, b: FrameIdentity): boolean {
    return a !== undefined && a.identity === b.identity && a.generation === b.generation && a.documentGeneration === b.documentGeneration;
}
function pageValid(page: unknown): page is string {
    return typeof page === "string" && page.length <= 512 && /^\/x\/[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+$/.test(page)
        && page.split("/").every((part) => part !== "." && part !== "..");
}
function boundsValid(value: unknown): value is Bounds {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const b = value as Record<string, unknown>;
    return [b.x, b.y, b.width, b.height].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100000)
        && (b.width as number) > 0 && (b.height as number) > 0;
}
export function saveUrlValid(value: unknown, origin: string | undefined, page: string): value is string {
    if (typeof value !== "string" || value.length > 8192 || origin === undefined || /%(?:2e|2f|5c)/i.test(value) || value.includes("\\") || /(?:^|\/)\.{1,2}(?:\/|[?#]|$)/.test(value)) return false;
    try {
        const url = new URL(value);
        const base = new URL(origin);
        return (base.protocol === "http:" || base.protocol === "https:") && url.origin === base.origin
            && !url.username && !url.password && url.pathname.startsWith(`${page}/api/`) && !url.hash;
    } catch { return false; }
}
export class PageServerSave {
    private gestures = new WeakMap<object, Gesture>();
    private readonly tickets = new Map<string, Ticket>();
    private pending = 0;
    private active = false;
    private epoch = 0;
    constructor(private readonly deps: SaveDependencies) {}
    mouse(owner: object, x: number, y: number): void {
        if (Number.isFinite(x) && Number.isFinite(y)) this.gestures.set(owner, { time: Date.now(), kind: "mouse", x, y });
    }
    keyboard(owner: object): void { this.gestures.set(owner, { time: Date.now(), kind: "keyboard" }); }
    async begin(owner: object, frameName: unknown, page: unknown, name: unknown, bounds: unknown, focused: unknown, zoom: number): Promise<string | undefined> {
        const gesture = this.gestures.get(owner);
        this.gestures.delete(owner);
        if (typeof frameName !== "string" || !pageValid(page) || typeof name !== "string" || name.length === 0 || name.length > 1024
            || !boundsValid(bounds) || typeof focused !== "boolean" || !Number.isFinite(zoom) || zoom <= 0 || gesture === undefined
            || Date.now() - gesture.time > 1000 || Date.now() < gesture.time || this.tickets.size + this.pending >= LIMIT
            || this.active || this.deps.workerRunning()) return fail();
        if (gesture.kind === "keyboard" ? !focused : gesture.x! < bounds.x * zoom || gesture.x! >= (bounds.x + bounds.width) * zoom
            || gesture.y! < bounds.y * zoom || gesture.y! >= (bounds.y + bounds.height) * zoom) return fail();
        const frame = this.deps.verify(owner, frameName, page);
        if (frame === undefined) return fail();
        const safe = basename(name.replace(/[\\/\x00-\x1f\x7f<>:"|?*]/g, "_")).replace(/^\.+/, "").slice(0, 180) || "download";
        const epoch = this.epoch;
        this.pending++;
        let target: string | undefined;
        try { target = await this.deps.choose(safe); }
        catch { return fail(); }
        finally { this.pending--; }
        if (target === undefined) return undefined;
        if (epoch !== this.epoch || !same(this.deps.verify(owner, frameName, page), frame) || this.tickets.size >= LIMIT
            || this.active || this.deps.workerRunning()) return fail();
        const id = randomUUID();
        const controller = new AbortController();
        const timer = setTimeout(() => this.remove(id), TTL);
        timer.unref?.();
        this.tickets.set(id, { owner, frameName, pagePath: page, frame, target, expires: Date.now() + TTL, controller, started: false, timer });
        return id;
    }
    async complete(owner: object, id: unknown, url: unknown): Promise<void> {
        if (typeof id !== "string") return fail();
        const ticket = this.tickets.get(id);
        if (ticket === undefined || ticket.owner !== owner || ticket.started || ticket.expires <= Date.now()
            || !same(this.deps.verify(owner, ticket.frameName, ticket.pagePath), ticket.frame)
            || !saveUrlValid(url, this.deps.origin(), ticket.pagePath) || this.active || this.deps.workerRunning()) return fail();
        ticket.started = true;
        const temporaryPath = join(dirname(ticket.target), `.vera-save-${randomUUID()}.tmp`);
        ticket.temporaryPath = temporaryPath;
        this.active = true;
        try {
            const handle = await open(temporaryPath, "wx", 0o600);
            await handle.close();
            if (ticket.controller.signal.aborted) return fail();
            const reply = await this.deps.run({ url, temporaryPath }, { signal: ticket.controller.signal, onExit: () => {
                if (ticket.controller.signal.aborted) void unlink(temporaryPath).catch(() => {});
            } });
            if (!reply.ok || ticket.controller.signal.aborted || this.tickets.get(id) !== ticket || ticket.expires <= Date.now()
                || !same(this.deps.verify(owner, ticket.frameName, ticket.pagePath), ticket.frame)) return fail();
            let mode: number;
            try {
                const target = await lstat(ticket.target);
                if (!target.isFile()) return fail();
                mode = target.mode & 0o7777;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
                mode = 0o666 & ~process.umask();
            }
            const temporary = await open(temporaryPath, constants.O_RDONLY | constants.O_NOFOLLOW);
            try { await temporary.chmod(mode); } finally { await temporary.close(); }
            if (ticket.controller.signal.aborted || this.tickets.get(id) !== ticket || ticket.expires <= Date.now()
                || !same(this.deps.verify(owner, ticket.frameName, ticket.pagePath), ticket.frame)) return fail();
            await rename(temporaryPath, ticket.target);
            ticket.temporaryPath = undefined;
        } catch {
            return fail();
        } finally {
            this.remove(id);
            if (ticket.temporaryPath !== undefined) await unlink(ticket.temporaryPath).catch(() => {});
            this.active = false;
        }
    }
    cancel(owner: object, id: unknown): void {
        if (typeof id !== "string") return fail();
        const ticket = this.tickets.get(id);
        if (ticket === undefined || ticket.owner !== owner) return fail();
        this.remove(id);
    }
    clear(owner?: object): void {
        this.epoch++;
        for (const [id, ticket] of this.tickets) if (owner === undefined || ticket.owner === owner) this.remove(id);
        if (owner !== undefined) this.gestures.delete(owner);
        else this.gestures = new WeakMap();
    }
    private remove(id: string): void {
        const ticket = this.tickets.get(id);
        if (ticket === undefined) return;
        this.tickets.delete(id);
        clearTimeout(ticket.timer);
        ticket.controller.abort();
        if (ticket.temporaryPath !== undefined) void unlink(ticket.temporaryPath).catch(() => {});
    }
}

import { mountEditor } from "../../../packages/notes/src/index.ts";
import { wikiDisplays } from "../../../packages/notes/src/inline-markup.ts";
import { escapeWikiTitle, parseWikiTarget } from "../link-target.ts";
import type { BacklinkCursor, LinkResolution, NotesApi } from "./api.ts";

export type OpenLink = (id: string, paragraph: number | null, blockId?: string | null, rev?: number, heading?: string | null) => void;

interface EmbedSlot {
    readonly target: string;
    version: number;
    editor?: ReturnType<typeof mountEditor>;
}

interface CachedTarget {
    readonly promise: Promise<LinkResolution>;
    readonly controller: AbortController;
    result?: LinkResolution;
    observedRev?: number;
}

const MAX_EMBEDS = 50;

export class NoteLinks {
    readonly backlinks = document.createElement("section");
    readonly followNotice = document.createElement("div");
    private cursor: BacklinkCursor | null = null;
    private generation = 0;
    private loadingBacklinks = false;
    private reloadBacklinks = false;
    private pressedPage: HTMLButtonElement | undefined;
    private previousPageCursor: BacklinkCursor | null = null;
    private disposed = false;
    private followGeneration = 0;
    private followRequest: AbortController | undefined;
    private readonly disposal = new AbortController();
    private noticeGeneration = 0;
    private pendingEmbeds = 0;
    private readonly embeds = new Map<HTMLElement, EmbedSlot>();
    private readonly cache = new Map<string, CachedTarget>();
    private pollIndex = 0;

    constructor(
        private readonly api: NotesApi,
        private readonly id: string,
        private readonly open: OpenLink,
        private readonly report: (message: string) => void,
        private readonly beforeRestore: (id: string) => Promise<boolean> = async () => true,
        private readonly afterRestore: OpenLink = open,
        private readonly restoreBlock: (id: string, blockId: string) => Promise<unknown> = (target, blockId) => api.restoreBlock(target, blockId),
    ) {
        this.backlinks.className = "notes-backlinks";
        this.followNotice.className = "notes-notice notes-link-notice";
        this.followNotice.setAttribute("role", "status");
        void this.loadBacklinks();
    }

    destroy(): void {
        this.disposed = true;
        this.generation++;
        this.disposal.abort();
        this.followRequest?.abort();
        this.followNotice.remove();
        for (const slot of this.embeds.values()) slot.editor?.destroy();
        this.embeds.clear();
        for (const entry of this.cache.values()) entry.controller.abort();
        this.cache.clear();
    }

    refreshBacklinks(): void {
        if (!this.disposed) void this.loadBacklinks();
    }

    embed(target: string): HTMLElement {
        this.pruneEmbeds();
        const element = document.createElement("span");
        element.className = "notes-embed";
        if (this.pendingEmbeds >= MAX_EMBEDS) {
            element.textContent = "Too many open embeds.";
            return element;
        }
        element.textContent = "Loading link...";
        this.pendingEmbeds++;
        queueMicrotask(() => {
            this.pendingEmbeds--;
            if (this.disposed || !element.isConnected) return;
            this.pruneEmbeds();
            if (this.embeds.size >= MAX_EMBEDS) {
                element.textContent = "Too many open embeds.";
                return;
            }
            const slot: EmbedSlot = { target, version: 0 };
            this.embeds.set(element, slot);
            void this.renderEmbed(element, slot);
        });
        return element;
    }

    refreshEmbeds(targetId?: string, observedRev?: number): void {
        this.pruneEmbeds();
        const targets = new Set<string>();
        for (const [target, entry] of this.cache) {
            if (targetId === undefined || !entry.result || ("id" in entry.result && entry.result.id === targetId)) {
                targets.add(target);
                this.cache.delete(target);
                entry.controller.abort();
            }
        }
        for (const [element, slot] of this.embeds) {
            if (targetId !== undefined && !targets.has(slot.target)) continue;
            void this.renderEmbed(element, slot);
            const entry = this.cache.get(slot.target);
            if (entry && observedRev !== undefined) entry.observedRev = observedRev;
        }
    }

    async pollTarget(): Promise<void> {
        this.pruneEmbeds();
        const active = new Set([...this.embeds.values()].map(slot => slot.target));
        const targets = [...this.cache].filter(([target, entry]) => active.has(target) && entry.result && "id" in entry.result && entry.result.id !== this.id).map(([, entry]) => entry);
        if (targets.length === 0) return;
        const entry = targets[this.pollIndex++ % targets.length]!;
        const result = entry.result;
        if (!result || !("id" in result)) return;
        try {
            const head = await this.api.head(result.id, this.disposal.signal);
            if (this.disposed || ![...this.cache.values()].includes(entry)) return;
            const known = entry.observedRev ?? result.rev;
            if (known === null || head.rev > known) {
                this.refreshEmbeds(result.id, head.rev);
            }
        } catch {
            if (!this.disposed && [...this.cache.values()].includes(entry)) this.refreshEmbeds(result.id);
        }
    }

    clearFollowNotice(): void {
        this.noticeGeneration++;
        this.followRequest?.abort();
        this.followRequest = undefined;
        this.followNotice.replaceChildren();
    }

    follow(target: string): void {
        if (this.disposed) return;
        this.clearFollowNotice();
        const generation = ++this.followGeneration;
        const notice = this.noticeGeneration;
        const request = new AbortController();
        this.followRequest = request;
        void this.api.resolveLink(target, request.signal).then(result => {
            if (this.disposed || generation !== this.followGeneration || notice !== this.noticeGeneration) return;
            if (result.status === "resolved") this.open(result.id, result.paragraph, result.block_id, result.rev, parseWikiTarget(target)?.heading);
            else this.describe(this.followNotice, result);
        }).catch(error => {
            if (!this.disposed && generation === this.followGeneration && notice === this.noticeGeneration) this.followNotice.textContent = message(error);
        });
    }

    private pruneEmbeds(): void {
        for (const [element, slot] of this.embeds) {
            if (element.isConnected) continue;
            slot.version++;
            slot.editor?.destroy();
            this.embeds.delete(element);
        }
    }

    private cached(target: string): CachedTarget {
        const existing = this.cache.get(target);
        if (existing) return existing;
        while (this.cache.size >= MAX_EMBEDS) {
            const active = new Set([...this.embeds.values()].map(slot => slot.target));
            const unused = [...this.cache.keys()].find(key => !active.has(key));
            const evicted = unused ?? this.cache.keys().next().value!;
            this.cache.get(evicted)?.controller.abort();
            this.cache.delete(evicted);
        }
        const controller = new AbortController();
        const entry: CachedTarget = { controller, promise: this.api.resolveLink(target, controller.signal) };
        this.cache.set(target, entry);
        void entry.promise.then(result => {
            if (this.cache.get(target) === entry) entry.result = result;
        }, () => {
            if (this.cache.get(target) === entry) this.cache.delete(target);
        });
        return entry;
    }

    private async renderEmbed(element: HTMLElement, slot: EmbedSlot): Promise<void> {
        const version = ++slot.version;
        try {
            const result = await this.cached(slot.target).promise;
            if (this.disposed || !element.isConnected || slot.version !== version) return;
            slot.editor?.destroy();
            slot.editor = undefined;
            const parsed = parseWikiTarget(slot.target);
            if (result.status === "resolved" && parsed && (parsed.blockId || (parsed.heading === null && parsed.label === null))) {
                element.replaceChildren();
                slot.editor = mountEditor(element, { text: result.text, readOnly: true });
            } else if (result.status === "resolved") this.describe(element, { status: "missing" });
            else this.describe(element, result);
        } catch (error) {
            if (!this.disposed && element.isConnected && slot.version === version) element.textContent = `Could not resolve link: ${message(error)}`;
        }
    }

    private describe(element: HTMLElement, result: LinkResolution): void {
        element.replaceChildren();
        if (result.status === "missing") element.textContent = "Missing link target.";
        else if (result.status === "ambiguous") element.textContent = "Several notes share the title.";
        else if (result.status === "deleted") {
            if (result.rev === null) {
                element.textContent = "Deleted.";
                return;
            }
            element.append(`Deleted in rev ${result.rev}. `);
            const restore = document.createElement("button");
            restore.type = "button";
            restore.textContent = "Restore";
            const generation = this.followGeneration;
            const notice = this.noticeGeneration;
            const active = () => !this.disposed && (element !== this.followNotice || generation === this.followGeneration);
            restore.addEventListener("click", () => {
                restore.disabled = true;
                void (async () => {
                    if (!await this.beforeRestore(result.id)) throw new Error("Save the open note before restoring.");
                    await this.restoreBlock(result.id, result.block_id);
                    this.refreshEmbeds(result.id);
                    const refreshed = await this.api.resolveLink(`${escapeWikiTitle(result.title)}#^${result.block_id}`, this.disposal.signal);
                    if (active() && refreshed.status === "resolved") this.afterRestore(refreshed.id, refreshed.paragraph, refreshed.block_id, refreshed.rev);
                    else if (active() && (element !== this.followNotice || notice === this.noticeGeneration)) this.describe(element, refreshed);
                })().catch(error => {
                    if (active()) {
                        restore.disabled = false;
                        this.report(message(error));
                    }
                });
            });
            element.append(restore);
        }
    }

    private async loadBacklinks(): Promise<void> {
        if (this.loadingBacklinks) {
            this.reloadBacklinks = true;
            return;
        }
        this.loadingBacklinks = true;
        try {
            do {
                this.reloadBacklinks = false;
                const generation = ++this.generation;
                try {
                    const page = await this.api.backlinks(this.id, this.cursor, this.disposal.signal);
                    if (this.disposed || generation !== this.generation) return;
                    if (this.reloadBacklinks) continue;
                    const pressed = this.pressedPage;
                    this.pressedPage = undefined;
                    const pagerFocused = pressed !== undefined && document.activeElement === pressed;
                    const focused = this.backlinks.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
                    this.backlinks.replaceChildren();
                    const heading = document.createElement("h2");
                    heading.textContent = "Backlinks";
                    this.backlinks.append(heading);
                    for (const backlink of page.backlinks) {
                        const row = document.createElement("button");
                        row.type = "button";
                        row.className = "notes-backlink";
                        const title = document.createElement("strong");
                        title.textContent = backlink.title;
                        const text = document.createElement("span");
                        text.textContent = backlinkExcerpt(backlink.text);
                        row.append(title, text);
                        row.addEventListener("click", () => this.open(backlink.id, backlink.paragraph, backlink.block_id, backlink.rev));
                        this.backlinks.append(row);
                    }
                    if (page.backlinks.length === 0) {
                        const empty = document.createElement("p");
                        empty.className = "notes-muted";
                        empty.textContent = this.cursor === null && page.next_cursor === null ? "No backlinks." : "No backlinks on this page.";
                        this.backlinks.append(empty);
                    }
                    const first = this.button("First page", () => { this.previousPageCursor = this.cursor; this.cursor = null; this.pressedPage = first; void this.loadBacklinks(); });
                    const next = this.button("Next page", () => { this.previousPageCursor = this.cursor; this.cursor = page.next_cursor; this.pressedPage = next; void this.loadBacklinks(); });
                    if (this.cursor !== null) this.backlinks.append(first);
                    if (page.next_cursor !== null) this.backlinks.append(next);
                    if (pagerFocused) (pressed?.textContent === "First page" ? next : page.next_cursor !== null ? next : first).focus();
                    else if (focused?.textContent === "First page" && this.cursor !== null) first.focus();
                    else if (focused?.textContent === "Next page" && page.next_cursor !== null) next.focus();
                } catch (error) {
                    const failedPage = this.pressedPage !== undefined;
                    if (failedPage) {
                        this.cursor = this.previousPageCursor;
                        this.pressedPage = undefined;
                    }
                    if (!this.disposed && (failedPage || !this.reloadBacklinks) && generation === this.generation) this.report(`Could not load backlinks: ${message(error)}`);
                }
            } while (this.reloadBacklinks && !this.disposed);
        } finally {
            this.loadingBacklinks = false;
        }
    }

    private button(label: string, run: () => void): HTMLButtonElement {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "notes-button";
        button.textContent = label;
        button.addEventListener("click", run);
        return button;
    }
}

function backlinkExcerpt(text: string): string {
    let result = "";
    let offset = 0;
    for (const display of wikiDisplays(text)) {
        const target = parseWikiTarget(text.slice(display.from + 2, display.to - 2));
        if (!target) continue;
        result += text.slice(offset, display.from) + (target.label ?? target.title);
        offset = display.to;
    }
    return result + text.slice(offset);
}

function message(error: unknown): string {
    return error instanceof Error && error.message ? error.message : "Please try again.";
}

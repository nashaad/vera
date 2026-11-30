import { mountEditor } from "../../../packages/notes/src/index.ts";
import type { BacklinkCursor, LinkResolution, NotesApi } from "./api.ts";

export class NoteLinks {
    readonly backlinks = document.createElement("section");
    private cursor: BacklinkCursor | null = null;
    private generation = 0;
    private loadingBacklinks = false;
    private reloadBacklinks = false;
    private disposed = false;
    private followGeneration = 0;
    private notice: HTMLElement | undefined;
    private pendingEmbeds = 0;
    private readonly editors = new Map<HTMLElement, ReturnType<typeof mountEditor>>();

    constructor(
        private readonly api: NotesApi,
        private readonly id: string,
        private readonly open: (id: string, paragraph: number | null) => void,
        private readonly report: (message: string) => void,
        private readonly beforeRestore: (id: string) => Promise<boolean> = async () => true,
        private readonly afterRestore: (id: string, paragraph: number | null) => void = open,
        private readonly restoreBlock: (id: string, blockId: string) => Promise<unknown> = (target, blockId) => api.restoreBlock(target, blockId),
    ) {
        this.backlinks.className = "notes-backlinks";
        void this.loadBacklinks();
    }

    destroy(): void {
        this.disposed = true;
        this.generation++;
        this.notice?.remove();
        for (const editor of this.editors.values()) editor.destroy();
        this.editors.clear();
    }

    refreshBacklinks(): void {
        if (!this.disposed) void this.loadBacklinks();
    }

    embed(target: string): HTMLElement {
        for (const [element, editor] of this.editors) {
            if (!element.isConnected) {
                editor.destroy();
                this.editors.delete(element);
            }
        }
        const element = document.createElement("span");
        element.className = "notes-embed";
        if (this.editors.size + this.pendingEmbeds >= 50) {
            element.textContent = "Too many open embeds.";
            return element;
        }
        element.textContent = "Loading link...";
        this.pendingEmbeds++;
        queueMicrotask(() => {
            if (this.disposed || !element.isConnected) {
                this.pendingEmbeds--;
                return;
            }
            void this.resolve(target, element, true).finally(() => { this.pendingEmbeds--; });
        });
        return element;
    }

    follow(target: string): void {
        const generation = ++this.followGeneration;
        void this.api.resolveLink(target).then(result => {
            if (this.disposed || generation !== this.followGeneration) return;
            if (result.status === "resolved") this.open(result.id, result.paragraph);
            else {
                const notice = document.createElement("div");
                this.describe(notice, result);
                this.reportElement(notice);
            }
        }).catch(error => {
            if (!this.disposed && generation === this.followGeneration) this.report(message(error));
        });
    }

    private async resolve(target: string, element: HTMLElement, embed: boolean): Promise<void> {
        try {
            const result = await this.api.resolveLink(target);
            if (this.disposed || !element.isConnected) return;
            if (result.status === "resolved" && embed) {
                if (this.editors.size >= 50) {
                    element.textContent = "Too many open embeds.";
                    return;
                }
                element.replaceChildren();
                const editor = mountEditor(element, { text: result.text, readOnly: true });
                this.editors.set(element, editor);
            } else this.describe(element, result);
        } catch (error) {
            if (!this.disposed && element.isConnected) element.textContent = `Could not resolve link: ${message(error)}`;
        }
    }

    private describe(element: HTMLElement, result: LinkResolution): void {
        element.replaceChildren();
        if (result.status === "missing") element.textContent = "Missing link target.";
        else if (result.status === "ambiguous") element.textContent = "Several notes share the title.";
        else if (result.status === "deleted") {
            element.append(`Deleted in rev ${result.rev}. `);
            const restore = document.createElement("button");
            restore.type = "button";
            restore.textContent = "Restore";
            restore.addEventListener("click", () => {
                restore.disabled = true;
                void (async () => {
                    if (!await this.beforeRestore(result.id)) throw new Error("Save the open note before restoring.");
                    await this.restoreBlock(result.id, result.block_id);
                    const refreshed = await this.api.resolveLink(`${result.title}#^${result.block_id}`);
                    if (!this.disposed && refreshed.status === "resolved") this.afterRestore(refreshed.id, refreshed.paragraph);
                    else if (!this.disposed) this.describe(element, refreshed);
                })().catch(error => {
                    if (!this.disposed) {
                        restore.disabled = false;
                        this.report(message(error));
                    }
                });
            });
            element.append(restore);
        }
    }

    private reportElement(element: HTMLElement): void {
        this.notice?.remove();
        this.notice = element;
        this.backlinks.before(element);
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
                    const page = await this.api.backlinks(this.id, this.cursor);
                    if (this.disposed || generation !== this.generation) return;
                    if (this.reloadBacklinks) continue;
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
                        text.textContent = backlink.text;
                        row.append(title, text);
                        row.addEventListener("click", () => this.open(backlink.id, backlink.paragraph));
                        this.backlinks.append(row);
                    }
                    if (this.cursor !== null) this.backlinks.append(this.button("First page", () => { this.cursor = null; void this.loadBacklinks(); }));
                    if (page.next_cursor !== null) this.backlinks.append(this.button("Next page", () => { this.cursor = page.next_cursor; void this.loadBacklinks(); }));
                } catch (error) {
                    if (!this.disposed && !this.reloadBacklinks && generation === this.generation) this.report(`Could not load backlinks: ${message(error)}`);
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

function message(error: unknown): string {
    return error instanceof Error && error.message ? error.message : "Please try again.";
}

import { diffLines, diffWordsWithSpace } from "diff";
import { relativeTime } from "../../../clients/ui/src/protocol/sessions.ts";
import type { NoteRevision } from "../types.ts";
import { NotesApi } from "./api.ts";

const PAGE_SIZE = 50;
const MAX_REVISIONS = 200;

export class HistoryView {
    readonly element = document.createElement("div");
    private readonly list = document.createElement("div");
    private readonly detail = document.createElement("div");
    private readonly paging = document.createElement("div");
    private revisions: readonly NoteRevision[] = [];
    private next: number | null = null;
    private generation = 0;
    private selection = 0;
    private selectedRev: number | undefined;
    private droppedPages = false;
    private loading = false;
    private destroyed = false;

    constructor(private readonly api: NotesApi, private readonly id: string, private readonly restore: (rev: number) => Promise<void>) {
        this.element.className = "notes-history";
        const sidebar = document.createElement("div");
        sidebar.className = "notes-history-sidebar";
        this.list.setAttribute("aria-label", "Revisions");
        this.paging.className = "notes-history-paging";
        this.detail.className = "notes-history-detail";
        sidebar.append(this.list, this.paging);
        this.element.append(sidebar, this.detail);
    }

    open(): void {
        if (this.loading || this.destroyed) return;
        this.selection++;
        this.selectedRev = undefined;
        this.revisions = [];
        this.next = null;
        this.droppedPages = false;
        this.list.replaceChildren();
        this.detail.textContent = "Loading history...";
        void this.load();
    }

    destroy(): void {
        this.destroyed = true;
        this.generation++;
        this.selection++;
    }

    private async load(before?: number): Promise<void> {
        if (this.loading) return;
        this.loading = true;
        const generation = ++this.generation;
        this.renderPaging();
        try {
            const page = await this.api.history(this.id, before);
            if (this.destroyed || generation !== this.generation) return;
            while (this.revisions.length + page.revisions.length > MAX_REVISIONS && this.revisions.length > 0) {
                this.revisions = this.revisions.slice(PAGE_SIZE);
                this.droppedPages = true;
            }
            this.revisions = [...this.revisions, ...page.revisions];
            this.next = page.next_before;
            this.renderList();
            if (before === undefined && this.revisions[0]) void this.select(this.revisions[0].rev);
            else if (before === undefined) this.detail.textContent = "No revisions yet.";
        } catch (error) {
            if (!this.destroyed && generation === this.generation) this.detail.textContent = message(error);
        } finally {
            if (generation === this.generation) {
                this.loading = false;
                this.renderPaging();
            }
        }
    }

    private renderList(): void {
        this.list.replaceChildren();
        for (const revision of this.revisions) {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "notes-history-row";
            if (revision.rev === this.selectedRev) row.setAttribute("aria-current", "true");
            const number = document.createElement("strong");
            number.textContent = `rev ${revision.rev}`;
            const author = document.createElement("span");
            author.className = "notes-history-author";
            author.textContent = `${revision.author} · ${revision.kind}`;
            author.title = author.textContent;
            const time = document.createElement("span");
            time.className = "notes-row-date";
            time.textContent = relativeTime(revision.createdAt, Date.now());
            time.title = new Date(revision.createdAt).toLocaleString();
            row.setAttribute("aria-label", `rev ${revision.rev}, ${revision.author}, ${revision.kind}, ${time.textContent}`);
            row.append(number, author, time);
            row.addEventListener("click", () => void this.select(revision.rev));
            this.list.append(row);
        }
    }

    private renderPaging(): void {
        this.paging.replaceChildren();
        if (this.next !== null) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "notes-button";
            button.textContent = "Load more";
            button.disabled = this.loading;
            button.addEventListener("click", () => { if (this.next !== null) void this.load(this.next); });
            this.paging.append(button);
        }
        if (this.droppedPages) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "notes-button";
            button.textContent = "Back to latest";
            button.disabled = this.loading;
            button.addEventListener("click", () => this.open());
            this.paging.append(button);
        }
    }

    private async select(rev: number): Promise<void> {
        const selection = ++this.selection;
        this.selectedRev = rev;
        this.renderList();
        this.detail.textContent = "Loading revision...";
        try {
            const [current, previous] = await Promise.all([
                this.api.revision(this.id, rev),
                rev > 1 ? this.api.revision(this.id, rev - 1) : Promise.resolve({ text: "" }),
            ]);
            if (this.destroyed || selection !== this.selection) return;
            this.detail.replaceChildren();
            const heading = document.createElement("h3");
            heading.textContent = rev > 1 ? `rev ${rev - 1} to rev ${rev}` : "rev 1";
            const diff = document.createElement("pre");
            diff.className = "notes-history-diff";
            renderDiff(diff, previous.text, current.text);
            const restore = document.createElement("button");
            restore.type = "button";
            restore.className = "notes-button";
            restore.textContent = "Restore as new revision";
            restore.addEventListener("click", () => {
                restore.disabled = true;
                void this.restore(rev).catch(error => {
                    if (!this.destroyed && selection === this.selection) {
                        const failure = document.createElement("p");
                        failure.className = "notes-error";
                        failure.textContent = message(error);
                        this.detail.append(failure);
                        restore.disabled = false;
                    }
                });
            });
            this.detail.append(heading, diff, restore);
        } catch (error) {
            if (!this.destroyed && selection === this.selection) this.detail.textContent = message(error);
        }
    }
}

export function renderDiff(root: HTMLElement, before: string, after: string): void {
    const changes = diffLines(before, after);
    for (let index = 0; index < changes.length; index++) {
        const change = changes[index]!;
        const next = changes[index + 1];
        if (change.removed && next?.added) {
            for (const word of diffWordsWithSpace(change.value, next.value)) appendDiff(root, word.value, word.added ? "added" : word.removed ? "removed" : "");
            index++;
        } else {
            appendDiff(root, change.value, change.added ? "added" : change.removed ? "removed" : "");
        }
    }
}

function appendDiff(root: HTMLElement, text: string, kind: string): void {
    const span = document.createElement(kind === "added" ? "ins" : kind === "removed" ? "del" : "span");
    span.textContent = text;
    root.append(span);
}

function message(error: unknown): string {
    return error instanceof Error && error.message ? error.message : "Please try again.";
}

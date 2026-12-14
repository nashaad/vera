import { button, marked, text } from "./discovery-dom.ts";
import { attachRowMenu } from "./row-menu.ts";
import type { ContextMenuItem } from "./context-menu.ts";
import { PAGE_SIZE, type Row } from "./discovery-types.ts";
import { attachNoteDrag, type NoteDragDesktop } from "./note-drag.ts";

export interface ResultListEvents {
    open(row: Row, newTab?: boolean): void;
    rename(row: Row, node: HTMLElement): void;
    menu(row: Row, node: HTMLElement): readonly ContextMenuItem[];
    page(step: -1 | 1, pressed: HTMLButtonElement): void;
}

export interface ListView {
    readonly rows: readonly Row[];
    readonly selected: string | undefined;
    readonly page: number;
    readonly notes: number;
    readonly hasNext: boolean;
    readonly empty: string;
    readonly paths: boolean;
}

export class ResultList {
    readonly element = document.createElement("div");
    readonly paging = document.createElement("footer");
    private readonly previous: HTMLButtonElement;
    private readonly next: HTMLButtonElement;
    private readonly count = document.createElement("span");
    private focusKey: string | undefined;

    constructor(private readonly host: HTMLElement, private readonly events: ResultListEvents, private readonly desktop: NoteDragDesktop) {
        this.element.className = "notes-list";
        this.element.append(text("p", "Loading notes...", "notes-empty notes-loading"));
        this.paging.className = "notes-paging";
        this.previous = button("‹", () => events.page(-1, this.previous));
        this.previous.setAttribute("aria-label", "Previous page");
        this.next = button("›", () => events.page(1, this.next));
        this.next.setAttribute("aria-label", "Next page");
        this.previous.disabled = true;
        this.next.disabled = true;
        this.paging.append(this.previous, this.count, this.next);
        this.element.addEventListener("keydown", event => this.move(event));
    }

    get keys(): readonly string[] {
        return Array.from(this.element.querySelectorAll<HTMLElement>(".notes-row"), row => row.dataset.key!);
    }

    focused(): string | undefined {
        return this.element.contains(document.activeElement) ? this.focusKey : undefined;
    }

    focus(key: string): void {
        for (const row of this.element.querySelectorAll<HTMLElement>(".notes-row")) {
            if (row.dataset.key === key) row.focus({ preventScroll: true });
        }
    }

    render(view: ListView, scroll?: number): void {
        const hadFocus = this.element.contains(document.activeElement);
        const top = scroll ?? this.element.scrollTop;
        const keys = new Set(view.rows.map(row => row.id));
        if (this.focusKey === undefined || !keys.has(this.focusKey)) {
            this.focusKey = view.selected !== undefined && keys.has(view.selected) ? view.selected : view.rows[0]?.id;
        }
        this.element.replaceChildren();
        for (const row of view.rows) this.element.append(this.row(row, view));
        if (!view.rows.length) this.element.append(text("p", view.empty, "notes-empty"));
        this.element.scrollTop = top;
        if (hadFocus && this.focusKey !== undefined) this.focus(this.focusKey);
        const start = view.page * PAGE_SIZE;
        this.count.textContent = view.notes ? `${start + 1}–${start + view.notes}` : "0";
        this.setPagers(view.page > 0, view.hasNext);
        this.paging.hidden = view.page === 0 && !view.hasNext;
    }

    refuse(message: string): void {
        const notice = text("p", message, "notes-empty notes-error");
        notice.setAttribute("role", "alert");
        this.clear(notice);
    }

    clear(notice?: HTMLElement): void {
        this.element.replaceChildren(...(notice ? [notice] : []));
        this.count.textContent = "";
        this.setPagers(false, false);
        this.paging.hidden = true;
    }

    stopLoading(): void {
        this.element.querySelector(".notes-loading")?.remove();
    }

    markSelected(id: string | undefined): void {
        for (const row of this.element.querySelectorAll<HTMLElement>(".notes-row")) {
            if (row.dataset.key === id) row.setAttribute("aria-current", "true");
            else row.removeAttribute("aria-current");
        }
    }

    // A pager that turns disabled while focused hands focus to the other one.
    private setPagers(previous: boolean, next: boolean): void {
        const focused = document.activeElement;
        this.previous.disabled = !previous;
        this.next.disabled = !next;
        if (focused === this.previous && !previous && next) this.next.focus();
        if (focused === this.next && !next && previous) this.previous.focus();
    }

    private row(row: Row, view: ListView): HTMLElement {
        const node = document.createElement("div");
        node.className = "notes-row";
        if (row.kind === "note") attachNoteDrag(node, row.id, this.desktop);
        node.setAttribute("role", "button");
        node.dataset.key = row.id;
        node.dataset.kind = row.kind;
        node.tabIndex = row.id === this.focusKey ? 0 : -1;
        if (row.id === view.selected) node.setAttribute("aria-current", "true");
        const title = text("span", `${row.kind === "folder" ? "▸  " : ""}${row.title || "Untitled note"}`, "notes-row-title");
        node.append(title);
        if (row.snippet) {
            const snippet = text("span", "", "sub");
            marked(snippet, row.snippet);
            node.append(snippet);
        }
        if (view.paths && row.path) node.append(text("small", row.path, "sub"));
        node.append(attachRowMenu({
            row: node,
            title: row.title,
            container: this.host,
            items: () => this.events.menu(row, title),
        }));
        node.addEventListener("click", event => {
            if (!(event.target as HTMLElement).closest(".notes-rename")) this.events.open(row, event.metaKey || event.ctrlKey);
        });
        node.addEventListener("focus", () => {
            this.focusKey = row.id;
            for (const item of this.element.querySelectorAll<HTMLElement>(".notes-row")) item.tabIndex = item === node ? 0 : -1;
        });
        node.addEventListener("keydown", event => {
            if (event.target !== node) return;
            if (event.key === "F2") {
                event.preventDefault();
                return this.events.rename(row, node);
            }
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            this.events.open(row, event.metaKey || event.ctrlKey);
        });
        return node;
    }

    private move(event: KeyboardEvent): void {
        const target = event.target as HTMLElement;
        if (!target.classList.contains("notes-row") || event.metaKey || event.ctrlKey || event.altKey) return;
        const rows = Array.from(this.element.querySelectorAll<HTMLElement>(".notes-row"));
        const index = rows.indexOf(target);
        const last = rows.length - 1;
        const steps: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, PageDown: index + 8, PageUp: index - 8, Home: 0, End: last };
        const next = steps[event.key];
        if (next === undefined) return;
        event.preventDefault();
        rows[Math.max(0, Math.min(last, next))]?.focus();
    }
}

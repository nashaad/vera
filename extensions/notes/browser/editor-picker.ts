import type { EditorIdentity, EditorPage } from "./api.ts";

export function sameEditor(a: EditorIdentity | null, b: EditorIdentity | null): boolean {
    return a === null ? b === null : b !== null && a.extensionId === b.extensionId && a.pageId === b.pageId;
}

export class EditorPicker {
    readonly element: HTMLElement;
    private readonly trigger: HTMLButtonElement;
    private readonly menu: HTMLElement;
    private pages: readonly EditorPage[] = [];
    private selected: EditorIdentity | null = null;
    private busy = false;

    constructor(private readonly select: (editor: EditorIdentity | null) => void, private readonly makeDefault: () => void) {
        this.element = document.createElement("div");
        this.element.className = "notes-editor-picker";
        this.trigger = document.createElement("button");
        this.trigger.type = "button";
        this.trigger.className = "notes-button";
        this.trigger.textContent = "Open with";
        this.trigger.setAttribute("aria-haspopup", "menu");
        this.trigger.setAttribute("aria-expanded", "false");
        this.menu = document.createElement("div");
        this.menu.className = "notes-editor-menu";
        this.menu.setAttribute("role", "menu");
        this.menu.hidden = true;
        this.trigger.addEventListener("click", () => this.setOpen(this.menu.hidden));
        this.element.addEventListener("keydown", event => {
            if (event.key === "Escape" && !this.menu.hidden) {
                event.preventDefault();
                event.stopPropagation();
                this.setOpen(false);
                this.trigger.focus();
            }
        });
        this.element.append(this.trigger, this.menu);
        this.render();
    }

    update(pages: readonly EditorPage[], selected: EditorIdentity | null, busy: boolean): void {
        this.pages = pages;
        this.selected = selected;
        this.busy = busy;
        this.render();
    }

    private setOpen(open: boolean): void {
        this.menu.hidden = !open;
        this.trigger.setAttribute("aria-expanded", String(open));
    }

    private render(): void {
        this.trigger.disabled = this.busy;
        this.menu.replaceChildren();
        const add = (label: string, editor: EditorIdentity | null): void => {
            const button = document.createElement("button");
            button.type = "button";
            button.setAttribute("role", "menuitemradio");
            button.setAttribute("aria-checked", String(sameEditor(this.selected, editor)));
            button.textContent = label;
            button.disabled = this.busy;
            button.addEventListener("click", () => { this.setOpen(false); this.select(editor); });
            this.menu.append(button);
        };
        const addPage = (page: EditorPage): void => {
            const duplicate = page.title === "Vera editor" || this.pages.some(other => other !== page && other.title === page.title);
            add(duplicate ? `${page.title} · ${page.extensionId}${this.pages.some(other => other !== page && other.title === page.title && other.extensionId === page.extensionId) ? ` / ${page.pageId}` : ""}` : page.title, { extensionId: page.extensionId, pageId: page.pageId });
        };
        add("Vera editor", null);
        const source = this.pages.find(page => page.extensionId === "vera.notes-source" && page.pageId === "source");
        if (source !== undefined) addPage(source);
        for (const page of this.pages) {
            if (page !== source) addPage(page);
        }
        const makeDefault = document.createElement("button");
        makeDefault.type = "button";
        makeDefault.setAttribute("role", "menuitem");
        makeDefault.textContent = "Make this the default";
        makeDefault.disabled = this.busy;
        makeDefault.addEventListener("click", () => { this.setOpen(false); this.makeDefault(); });
        this.menu.append(makeDefault);
    }
}

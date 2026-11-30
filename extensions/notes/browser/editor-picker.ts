import type { EditorIdentity, EditorPage } from "./api.ts";
import { AccessibleMenu } from "./menu.ts";

export function sameEditor(a: EditorIdentity | null, b: EditorIdentity | null): boolean {
    return a === null ? b === null : b !== null && a.extensionId === b.extensionId && a.pageId === b.pageId;
}

export class EditorPicker {
    readonly element: HTMLElement;
    private readonly trigger: HTMLButtonElement;
    private readonly menu: HTMLElement;
    private readonly controls: AccessibleMenu;
    private pages: readonly EditorPage[] = [];
    private selected: EditorIdentity | null = null;
    private busy = false;

    constructor(private readonly select: (editor: EditorIdentity | null) => void, private readonly makeDefault: () => void) {
        this.controls = new AccessibleMenu("Open with", { className: "notes-editor-picker" });
        this.element = this.controls.element;
        this.trigger = this.controls.trigger;
        this.trigger.classList.add("notes-button");
        this.menu = this.controls.menu;
        this.menu.classList.add("notes-editor-menu");
        this.render();
    }

    update(pages: readonly EditorPage[], selected: EditorIdentity | null, busy: boolean): void {
        this.pages = pages;
        this.selected = selected;
        this.busy = busy;
        this.render();
    }

    destroy(): void {
        this.controls.destroy();
    }

    private render(): void {
        this.trigger.disabled = this.busy;
        if (this.busy) this.controls.close(false);
        this.menu.replaceChildren();
        const add = (label: string, editor: EditorIdentity | null): void => {
            const button = document.createElement("button");
            button.type = "button";
            button.setAttribute("role", "menuitemradio");
            button.setAttribute("aria-checked", String(sameEditor(this.selected, editor)));
            button.textContent = label;
            button.disabled = this.busy;
            button.addEventListener("click", () => this.select(editor));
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
        makeDefault.addEventListener("click", () => this.makeDefault());
        this.menu.append(makeDefault);
    }
}

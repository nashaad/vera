import { boundMenuPosition, sizeMenu } from "./menu.ts";

export interface ContextMenuItem {
    readonly label: string;
    readonly run: () => void;
    readonly key?: string;
}

export function showContextMenu(
    container: HTMLElement,
    x: number,
    y: number,
    items: readonly ContextMenuItem[],
    returnFocus: () => void,
    onClose?: () => void,
): (focus?: boolean) => void {
    const doc = container.ownerDocument;
    const view = doc.defaultView!;
    const menu = doc.createElement("div");
    menu.className = "notes-context-menu";
    menu.setAttribute("role", "menu");
    let closed = false;
    const close = (focus = true): void => {
        if (closed) return;
        closed = true;
        doc.removeEventListener("pointerdown", outside, true);
        view.removeEventListener("resize", place);
        view.removeEventListener("blur", leftFrame);
        menu.remove();
        onClose?.();
        if (focus) returnFocus();
    };
    const outside = (event: Event): void => {
        if (menu.contains(event.target as Node)) return;
        event.preventDefault();
        close();
    };
    // A press outside the Notes frame only shows here as the window losing focus.
    const leftFrame = (): void => close(false);
    const place = (): void => {
        const { width, height, margin } = sizeMenu(menu);
        const bounds = menu.getBoundingClientRect();
        menu.style.left = `${boundMenuPosition(x, bounds.width, width, margin)}px`;
        menu.style.top = `${boundMenuPosition(y, bounds.height, height, margin)}px`;
    };
    const buttons = items.map(item => {
        const button = doc.createElement("button");
        button.type = "button";
        button.setAttribute("role", "menuitem");
        button.textContent = item.label;
        if (item.key !== undefined) {
            const key = doc.createElement("kbd");
            key.className = "notes-menu-key";
            key.textContent = item.key;
            button.setAttribute("aria-keyshortcuts", item.key);
            button.append(key);
        }
        button.addEventListener("click", () => { close(); item.run(); });
        menu.append(button);
        return button;
    });
    menu.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
        }
        const shortcut = event.metaKey || event.ctrlKey || event.altKey ? -1 : items.findIndex(item => item.key?.toLowerCase() === event.key.toLowerCase());
        if (shortcut >= 0) {
            event.preventDefault();
            event.stopPropagation();
            buttons[shortcut]?.click();
            return;
        }
        const current = buttons.indexOf(doc.activeElement as HTMLButtonElement);
        let next: number;
        if (event.key === "Home") next = 0;
        else if (event.key === "End") next = buttons.length - 1;
        else if (event.key === "ArrowDown") next = (current + 1) % buttons.length;
        else if (event.key === "ArrowUp") next = (current - 1 + buttons.length) % buttons.length;
        else if ((event.key === "Enter" || event.key === " ") && current >= 0) {
            event.preventDefault();
            buttons[current]?.click();
            return;
        } else return;
        event.preventDefault();
        buttons[next]?.focus();
    });
    container.append(menu);
    place();
    doc.addEventListener("pointerdown", outside, true);
    view.addEventListener("resize", place);
    view.addEventListener("blur", leftFrame);
    buttons[0]?.focus();
    return close;
}

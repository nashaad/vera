import { showContextMenu, type ContextMenuItem } from "./context-menu.ts";

export interface RowMenuTarget {
    readonly row: HTMLElement;
    readonly title: string;
    readonly container: HTMLElement;
    items(): readonly ContextMenuItem[];
}

let closeOpen: ((focus?: boolean) => void) | undefined;

export function closeRowMenu(): void {
    closeOpen?.(false);
    closeOpen = undefined;
}

// Item keys act only inside the open menu, so typing in the editor never triggers them.
export function attachRowMenu(target: RowMenuTarget): HTMLButtonElement {
    const { row } = target;
    const trigger = row.ownerDocument.createElement("button");
    trigger.type = "button";
    trigger.className = "notes-row-more";
    trigger.tabIndex = -1;
    trigger.textContent = "…";
    trigger.setAttribute("aria-label", `Actions for ${target.title}`);
    trigger.setAttribute("aria-haspopup", "menu");
    const open = (x: number, y: number, from: HTMLElement): void => {
        const items = target.items();
        if (!items.length) return;
        closeRowMenu();
        from.classList.add("notes-menu-open");
        let marked = true;
        const unmark = (): void => {
            if (marked) from.classList.remove("notes-menu-open");
            marked = false;
        };
        const close = showContextMenu(target.container, x, y, items, () => {
            unmark();
            if (row.isConnected && !row.hidden) row.focus({ preventScroll: true });
        });
        closeOpen = (focus?: boolean) => {
            unmark();
            close(focus);
        };
    };
    const openBelow = (from: HTMLElement): void => {
        const box = from.getBoundingClientRect();
        open(box.left, box.bottom, from === trigger ? row : from);
    };
    trigger.addEventListener("click", event => {
        event.stopPropagation();
        openBelow(trigger);
    });
    row.addEventListener("contextmenu", event => {
        event.preventDefault();
        open(event.clientX, event.clientY, row);
    });
    row.addEventListener("keydown", event => {
        if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
        event.preventDefault();
        openBelow(row);
    });
    return trigger;
}

import type { EditorView } from "@codemirror/view";
import { filterInsertItems, markdownTable, type InsertItem } from "./insert-items";

const GRID_SIZE = 8;
const MENU_WIDTH = 214;
const MENU_GAP = 4;
const EDGE = 8;

interface GridSize {
    columns: number;
    rows: number;
}

type Screen = "menu" | "grid";

export interface MenuSettings {
    items: InsertItem[];
    groupTabs: boolean;
}

export interface MenuMode {
    // A choice on a non-empty line goes on a new line under it.
    below: boolean;
    // Opened by typing "/": the line holds the filter and is replaced by the choice.
    slash: boolean;
    query: string;
}

export interface ShownMenu {
    close(): void;
    // Re-filters the list. Returns false when nothing matches.
    filter(query: string): boolean;
}

// Shows the menu at a document position. onClosed receives true when Escape closed it.
export function showInsertMenu(
    view: EditorView,
    position: number,
    settings: MenuSettings,
    mode: MenuMode,
    onClosed: (escaped: boolean) => void,
): ShownMenu {
    const popup = document.createElement("div");
    popup.className = "md-insert-menu";
    // Clicks inside the menu keep the editor focused.
    popup.addEventListener("mousedown", (event) => event.preventDefault());
    let screen: Screen = "menu";
    let items = filterInsertItems(settings.items, mode.query);
    let picked = 0;
    let size: GridSize = { columns: 1, rows: 1 };

    // A "/" line grows as the user types, so the line is found again at each choice.
    function targetLine() {
        return view.state.doc.lineAt(mode.slash ? view.state.selection.main.head : position);
    }

    function insertText(text: string, caretOffset: number) {
        const line = targetLine();
        const doc = view.state.doc;
        const onNewLine = mode.below && line.length > 0;
        const from = onNewLine ? line.to : line.from;
        const before = onNewLine ? line : line.number > 1 ? doc.line(line.number - 1) : null;
        const after = line.number < doc.lines ? doc.line(line.number + 1) : null;
        // Markdown joins a block to text on the next or previous line, so a blank line keeps them apart.
        const gapBefore = before && before.text.trim() !== "" ? "\n" : "";
        const gapAfter = after && after.text.trim() !== "" ? "\n" : "";
        const prefix = (onNewLine ? "\n" : "") + gapBefore;
        view.dispatch({
            changes: { from, to: line.to, insert: prefix + text + gapAfter },
            selection: { anchor: from + prefix.length + caretOffset },
            scrollIntoView: true,
        });
        view.focus();
    }

    function chooseItem(item: InsertItem) {
        if ("table" in item) {
            screen = "grid";
            render();
            return;
        }
        close(false);
        insertText(item.text, item.caret ?? item.text.length);
    }

    function chooseTable() {
        const table = markdownTable(size.columns, size.rows);
        close(false);
        insertText(table.text, table.caret);
    }

    function anchor() {
        return mode.slash ? view.state.selection.main.head : position;
    }

    function render() {
        popup.replaceChildren(...(screen === "menu" ? menuScreen() : [gridScreen()]));
        placeBeside(view, anchor(), popup);
        popup.querySelector(".picked")?.scrollIntoView?.({ block: "nearest" });
    }

    function menuScreen() {
        const list = document.createElement("div");
        list.className = "md-insert-list";
        list.setAttribute("role", "menu");
        const tabs = document.createElement("nav");
        let group = "";
        items.forEach((item, index) => {
            if (item.group !== group) {
                group = item.group;
                const heading = document.createElement("h4");
                heading.textContent = group;
                list.append(heading);
                tabs.append(groupTab(group, heading, list));
            }
            list.append(itemRow(item, index));
        });
        return settings.groupTabs ? [tabs, list] : [list];
    }

    function groupTab(group: string, heading: HTMLElement, list: HTMLElement) {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "md-insert-tab";
        tab.textContent = group;
        tab.addEventListener("click", () => {
            list.scrollTop = heading.offsetTop - list.offsetTop;
        });
        return tab;
    }

    function itemRow(item: InsertItem, index: number) {
        const row = document.createElement("button");
        row.type = "button";
        row.setAttribute("role", "menuitem");
        row.className = index === picked ? "md-insert-row picked" : "md-insert-row";
        row.textContent = item.label;
        row.addEventListener("mousemove", () => pickRow(index));
        row.addEventListener("click", () => chooseItem(item));
        return row;
    }

    // Moves the highlight without rebuilding the list under the pointer.
    function pickRow(index: number) {
        if (index === picked) return;
        picked = index;
        popup.querySelectorAll(".md-insert-row").forEach((row, rowIndex) => row.classList.toggle("picked", rowIndex === index));
    }

    function gridScreen() {
        const wrapper = document.createElement("div");
        const grid = document.createElement("div");
        grid.className = "md-insert-grid";
        grid.setAttribute("role", "grid");
        const label = document.createElement("div");
        label.className = "md-insert-grid-label";
        label.textContent = gridLabel(size);
        for (let row = 1; row <= GRID_SIZE; row++) {
            for (let column = 1; column <= GRID_SIZE; column++) {
                const cell = document.createElement("div");
                cell.className = column <= size.columns && row <= size.rows ? "md-insert-cell on" : "md-insert-cell";
                cell.setAttribute("role", "gridcell");
                cell.addEventListener("mouseover", () => highlight(column, row, grid, label));
                cell.addEventListener("click", () => {
                    size = { columns: column, rows: row };
                    chooseTable();
                });
                grid.append(cell);
            }
        }
        wrapper.append(grid, label);
        return wrapper;
    }

    function highlight(columns: number, rows: number, grid: HTMLElement, label: HTMLElement) {
        size = { columns, rows };
        grid.querySelectorAll(".md-insert-cell").forEach((cell, index) => {
            const on = index % GRID_SIZE < columns && Math.floor(index / GRID_SIZE) < rows;
            cell.classList.toggle("on", on);
        });
        label.textContent = gridLabel(size);
    }

    function clamp(value: number, max: number) {
        return Math.min(max, Math.max(1, value));
    }

    function onKeyDown(event: KeyboardEvent) {
        const moves: Record<string, [number, number]> = {
            ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
        };
        const key = event.key;
        if (!(key in moves) && key !== "Enter" && key !== "Escape") return;
        const sideways = key === "ArrowLeft" || key === "ArrowRight";
        // In a "/" menu the side arrows keep moving the caret.
        if (sideways && mode.slash && screen === "menu") return;
        event.preventDefault();
        event.stopPropagation();
        if (key === "Escape") return escape();
        if (key === "Enter") return enter();
        const [dx, dy] = moves[key]!;
        if (screen === "grid") {
            size = { columns: clamp(size.columns + dx, GRID_SIZE), rows: clamp(size.rows + dy, GRID_SIZE) };
        } else if (dy !== 0 && items.length > 0) {
            picked = (picked + dy + items.length) % items.length;
        }
        render();
    }

    function enter() {
        if (screen === "grid") return chooseTable();
        const item = items[picked];
        if (item) chooseItem(item);
    }

    function escape() {
        if (screen === "grid") {
            screen = "menu";
            return render();
        }
        close(true);
        view.focus();
    }

    function onPointerDown(event: Event) {
        const target = event.target as Node | null;
        if (target && !popup.contains(target) && !view.dom.querySelector(".md-insert-plus")?.contains(target)) close(false);
    }

    // The menu is fixed to the window, so it is placed again when the page under it scrolls or the window resizes.
    function follow(event: Event) {
        if (event.target instanceof Node && popup.contains(event.target)) return;
        placeBeside(view, anchor(), popup, () => close(false));
    }

    function close(escaped: boolean) {
        document.removeEventListener("keydown", onKeyDown, true);
        document.removeEventListener("pointerdown", onPointerDown, true);
        document.removeEventListener("scroll", follow, true);
        window.removeEventListener("resize", follow);
        popup.remove();
        onClosed(escaped);
    }

    function filter(query: string) {
        items = filterInsertItems(settings.items, query);
        picked = Math.min(picked, Math.max(0, items.length - 1));
        if (screen === "menu") render();
        return items.length > 0;
    }

    view.dom.append(popup);
    render();
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    // A "/" menu closes when its line stops matching, not on clicks in the editor.
    if (!mode.slash) document.addEventListener("pointerdown", onPointerDown, true);
    return { close: () => close(false), filter };
}

function gridLabel(size: GridSize) {
    const columns = size.columns === 1 ? "1 column" : `${size.columns} columns`;
    const rows = size.rows === 1 ? "1 row" : `${size.rows} rows`;
    return `${columns} × ${rows}`;
}

// Opens below the caret, or above it when the menu does not fit in the window. Measured after the editor update.
// When given, onHidden runs instead once the caret's line is out of sight, so keys stop reaching a menu nobody sees.
function placeBeside(view: EditorView, position: number, popup: HTMLElement, onHidden?: () => void) {
    view.requestMeasure({
        key: popup,
        read: (view) => ({
            // A measure queued before the menu closed or the document was replaced runs after it; the old position may be gone.
            anchor: popup.isConnected && position <= view.state.doc.length ? view.coordsAtPos(position) : null,
            gone: !popup.isConnected,
            height: popup.offsetHeight,
            scroller: view.scrollDOM.getBoundingClientRect(),
        }),
        write: ({ anchor, gone, height, scroller }) => {
            if (gone) return;
            const viewport = view.dom.ownerDocument.defaultView;
            const windowHeight = viewport?.innerHeight ?? Infinity;
            const visibleTop = Math.max(0, scroller.top);
            const visibleBottom = Math.min(windowHeight, scroller.bottom);
            if (onHidden && (!anchor || anchor.bottom < visibleTop || anchor.top > visibleBottom)) return onHidden();
            const left = anchor?.left ?? 0;
            const maxLeft = (viewport?.innerWidth ?? left + MENU_WIDTH) - MENU_WIDTH - EDGE;
            const below = (anchor?.bottom ?? 0) + MENU_GAP;
            const above = (anchor?.top ?? 0) - MENU_GAP - height;
            popup.style.left = `${Math.max(EDGE, Math.min(left, maxLeft))}px`;
            popup.style.top = `${below + height <= windowHeight - EDGE ? below : Math.max(EDGE, above)}px`;
        },
    });
}

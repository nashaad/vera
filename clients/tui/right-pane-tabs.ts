import { BoxRenderable, TextAttributes, TextRenderable, type CliRenderer, type MouseEvent } from "@opentui/core";

import { TUI_ELEMENT } from "./palette.ts";

export interface TuiRightPaneTab {
    readonly id: string;
    readonly title: string;
    readonly attention?: boolean;
}

export interface TuiRightPaneTabsTheme {
    readonly text: string;
    readonly muted: string;
}

export interface TuiRightPaneTabsOptions {
    readonly renderer: CliRenderer;
    readonly theme: TuiRightPaneTabsTheme;
    readonly onSelect: (id: string) => void;
    readonly onClose: (id: string) => void;
    readonly onAdd: () => void;
    readonly onBack?: () => void;
    readonly onHide?: () => void;
}

export interface TuiRightPaneTabs {
    readonly box: BoxRenderable;
    update(tabs: readonly TuiRightPaneTab[], selectedId: string | undefined, width: number): void;
    setTheme(theme: TuiRightPaneTabsTheme): void;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function titleAtWidth(title: string, width: number): string {
    const clean = title.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
    if (Bun.stringWidth(clean) <= width) return clean;
    let result = "";
    for (const { segment } of segmenter.segment(clean)) {
        if (Bun.stringWidth(result + segment) > width - 1) break;
        result += segment;
    }
    return `${result}…`;
}

export function createTuiRightPaneTabs(options: TuiRightPaneTabsOptions): TuiRightPaneTabs {
    const { renderer } = options;
    const box = new BoxRenderable(renderer, { id: "sidebar-tabs", height: 1, flexDirection: "row", flexShrink: 0, overflow: "hidden" });
    let theme = options.theme;
    let tabs: readonly TuiRightPaneTab[] = [];
    let selectedId: string | undefined;
    let width = 0;
    let start = 0;
    let pressed: string | undefined;

    function button(
        label: string,
        cells: number,
        key: string,
        action: () => void,
        selected?: boolean,
        style?: { fg?: string; bg?: string; bold?: boolean },
    ): TextRenderable {
        const text = new TextRenderable(renderer, {
            id: `sidebar-tab-${key}`,
            content: label,
            width: cells,
            height: 1,
            flexShrink: 0,
            selectable: false,
            wrapMode: "none",
            fg: style?.fg ?? (selected ? "#101218" : selected === false ? theme.text : theme.muted),
            bg: style?.bg ?? (selected ? "#68a8f7" : selected === false ? TUI_ELEMENT : undefined),
            attributes: style?.bold || selected ? TextAttributes.BOLD : undefined,
        });
        text.onMouseDown = (event: MouseEvent) => {
            if (event.button !== 0) return;
            pressed = key;
            event.stopPropagation();
        };
        text.onMouseOut = () => { pressed = undefined; };
        text.onMouseDrag = () => { pressed = undefined; };
        text.onMouseDragEnd = () => { pressed = undefined; };
        text.onMouseUp = (event: MouseEvent) => {
            const activate = event.button === 0 && pressed === key;
            pressed = undefined;
            event.stopPropagation();
            if (activate) action();
        };
        return text;
    }

    function render(): void {
        pressed = undefined;
        for (const child of box.getChildren()) child.destroyRecursively();
        box.width = width;
        if (width === 0) return;
        const rightWidth = Math.min(5, width);
        const minimumTabRoom = tabs.length > 1 ? 6 : tabs.length === 1 ? 4 : 0;
        const firstTab = tabs[Math.min(start, tabs.length - 1)];
        const titleWidth = firstTab ? Bun.stringWidth((firstTab.attention ? "! " : "") + firstTab.title) : 0;
        const desiredTabRoom = firstTab ? Math.min(13, Math.max(4, titleWidth + 3)) + (tabs.length > 1 ? 2 : 0) : 0;
        let backWidth = Math.min(7, width - rightWidth);
        let backLabel = "← Back ";
        if (backWidth === 7 && width - rightWidth - backWidth < desiredTabRoom && width - rightWidth - 5 >= minimumTabRoom) {
            backWidth = 5;
            backLabel = "Back ";
        }
        if (rightWidth === 5 && minimumTabRoom > 0 && width - rightWidth - backWidth < minimumTabRoom && width - rightWidth > minimumTabRoom) {
            backWidth = 1;
            backLabel = "←";
        }
        if (backWidth > 0) box.add(button(backLabel.slice(0, backWidth), backWidth, "back", () => options.onBack?.()));
        const inset = Math.min(3, Math.max(0, width - 7 - rightWidth - desiredTabRoom));
        const available = Math.max(0, width - backWidth - rightWidth - inset);
        const overflow = tabs.length > 1 && tabs.length * 10 > available;
        const controls = overflow && available >= 6 ? 2 : 0;
        const room = available - controls;
        const count = Math.min(tabs.length, room < 4 ? 0 : Math.max(1, Math.floor(room / 10)));
        start = Math.max(0, Math.min(start, Math.max(0, tabs.length - count)));
        if (controls) box.add(button("‹", 1, "previous", () => { start = Math.max(0, start - 1); render(); }));
        const tabWidth = count ? Math.min(13, Math.floor(room / count)) : 0;
        let used = controls;
        for (let index = start; index < start + count; index++) {
            const tab = tabs[index]!;
            const selected = tab.id === selectedId;
            const labelWidth = Math.max(1, tabWidth - 2);
            const title = titleAtWidth((tab.attention ? "! " : "") + tab.title, Math.max(1, labelWidth - 1));
            const label = " " + title + " ".repeat(Math.max(0, labelWidth - 1 - Bun.stringWidth(title)));
            const cells = Math.min(labelWidth, Bun.stringWidth(label));
            used += cells + 2;
            box.add(button(label, cells, `select:${tab.id}`, () => options.onSelect(tab.id), selected));
            const close = button("×", 1, `close:${tab.id}`, () => options.onClose(tab.id), selected);
            close.marginRight = 1;
            box.add(close);
        }
        if (controls) box.add(button("›", 1, "next", () => { start = Math.min(tabs.length - count, start + 1); render(); }));
        const gap = available - used;
        if (gap > 0) box.add(new BoxRenderable(renderer, { width: gap, height: 1, flexShrink: 0 }));
        const addWidth = rightWidth >= 2 ? Math.min(3, rightWidth - (rightWidth >= 3 ? 2 : 1)) : 0;
        if (addWidth > 0) {
            const label = addWidth === 3 ? " + " : addWidth === 2 ? "+ " : "+";
            box.add(button(label, addWidth, "add", options.onAdd, undefined, { fg: "#00002e", bg: "#63a8f8", bold: true }));
        }
        if (rightWidth >= 3) box.add(new BoxRenderable(renderer, { width: 1, height: 1, flexShrink: 0 }));
        if (rightWidth >= 1) box.add(button("›", 1, "hide", () => options.onHide?.(), undefined, { fg: "#3283b0" }));
        if (inset > 0) box.add(new BoxRenderable(renderer, { width: inset, height: 1, flexShrink: 0 }));
    }

    return {
        box,
        update(nextTabs, nextSelectedId, nextWidth) {
            const changedSelection = selectedId !== nextSelectedId;
            tabs = nextTabs;
            selectedId = nextSelectedId;
            width = Number.isFinite(nextWidth) ? Math.max(0, Math.floor(nextWidth)) : 0;
            box.visible = tabs.length > 0;
            if (changedSelection) {
                const selectedIndex = tabs.findIndex((tab) => tab.id === selectedId);
                if (selectedIndex >= 0) start = selectedIndex;
            }
            render();
        },
        setTheme(nextTheme) { theme = nextTheme; render(); },
    };
}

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

    function button(label: string, cells: number, key: string, action: () => void, selected?: boolean): TextRenderable {
        const text = new TextRenderable(renderer, {
            content: label,
            width: cells,
            height: 1,
            flexShrink: 0,
            selectable: false,
            wrapMode: "none",
            fg: selected ? "#101218" : selected === false ? theme.text : theme.muted,
            bg: selected ? "#68a8f7" : selected === false ? TUI_ELEMENT : undefined,
            attributes: selected ? TextAttributes.BOLD : undefined,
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
        const opener = "+";
        const available = width - opener.length;
        const overflow = tabs.length * 10 > available;
        const controls = overflow && available >= 5 ? 2 : 0;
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
        box.add(button(opener, opener.length, "add", options.onAdd));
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

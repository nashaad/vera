import { BoxRenderable, TextRenderable, type RenderContext } from "@opentui/core";
import type { VeraClientPickerRow } from "../../src/sdk/extensions.ts";
import { TUI_ACCENT, TUI_ELEMENT, TUI_MUTED, TUI_PANEL, TUI_TEXT } from "./palette.ts";
import { RIGHT_PANE_PICKER_LIMIT } from "./right-pane-picker-model.ts";

interface PickerLine {
    readonly text: string;
    readonly row?: number;
    readonly detail?: boolean;
}

export interface RightPanePickerView {
    readonly surface: BoxRenderable;
    update(rows: readonly VeraClientPickerRow[]): void;
    move(direction: "up" | "down"): void;
    select(): string | undefined;
    click(x: number, y: number): string | undefined;
    resize(width: number, height: number): void;
    destroy(): void;
}

export function createRightPanePickerView(renderer: RenderContext, width: number, height: number, notice?: string): RightPanePickerView {
    const surface = new BoxRenderable(renderer, { width, height, flexDirection: "column", backgroundColor: TUI_PANEL });
    let rows: readonly VeraClientPickerRow[] = [];
    let selected = 0;
    let offset = 0;
    let destroyed = false;
    let hitRows: (number | undefined)[] = [];

    function draw(): void {
        if (destroyed) return;
        for (const child of surface.getChildren()) child.destroy();
        const w = Math.max(0, Math.floor(width));
        const h = Math.max(0, Math.floor(height));
        surface.width = w;
        surface.height = h;
        hitRows = Array(h).fill(undefined);
        const lines: PickerLine[] = [];
        if (notice) {
            const max = Math.max(1, w - 2);
            let line = "";
            for (const word of notice.split(/\s+/)) {
                const next = line ? `${line} ${word}` : word;
                if (line && Bun.stringWidth(next) > max) {
                    lines.push({ text: line, detail: true });
                    line = word;
                } else {
                    line = next;
                }
            }
            if (line) lines.push({ text: line, detail: true });
            lines.push({ text: "" });
        }
        rows.forEach((row, index) => {
            if (row.heading && (index === 0 || row.heading !== rows[index - 1]?.heading || row.group !== rows[index - 1]?.group)) {
                if (lines.length) lines.push({ text: "" });
                let count = 0;
                for (let i = index; i < rows.length && rows[i]?.heading === row.heading && rows[i]?.group === row.group; i++) count++;
                lines.push({ text: `${row.heading}  ${count}` }, { text: "" });
            }
            lines.push({ text: row.label, row: index }, { text: row.description ?? "", row: index, detail: true });
        });
        const bodyHeight = Math.max(0, h - 4);
        const cursor = lines.findIndex((line) => line.row === selected);
        if (cursor < offset) offset = cursor;
        if (cursor >= offset + bodyHeight) offset = cursor - bodyHeight + 1;
        if (bodyHeight >= 2 && cursor + 1 >= offset + bodyHeight) offset = cursor + 2 - bodyHeight;
        offset = Math.max(0, Math.min(offset, Math.max(0, lines.length - bodyHeight)));
        const add = (content: string, fg: string, bg = TUI_PANEL): void => {
            surface.add(new TextRenderable(renderer, { content, width: w, height: 1, flexShrink: 0, selectable: false, fg, bg, wrapMode: "none" }));
        };
        const fit = (value: string, max: number): string => {
            const clean = value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
            if (Bun.stringWidth(clean) <= max) return clean;
            if (max <= 0) return "";
            let result = "";
            for (const char of clean) {
                if (Bun.stringWidth(result + char) > max - 1) break;
                result += char;
            }
            return `${result}…`;
        };
        if (h > 0) add(` ${fit("Open in sidebar", Math.max(0, w - 2))}`, TUI_TEXT);
        if (h > 1) add("", TUI_TEXT);
        for (let i = 0; i < bodyHeight; i++) {
            const line = lines[offset + i];
            if (!line) { add("", TUI_TEXT); continue; }
            const active = line.row !== undefined && line.row === selected;
            hitRows[i + 2] = line.row;
            const prefix = line.row === undefined ? " " : line.detail ? "   " : active ? " › " : "   ";
            const text = prefix + fit(line.text, Math.max(0, w - Bun.stringWidth(prefix) - 1));
            const content = active ? text + " ".repeat(Math.max(0, w - Bun.stringWidth(text))) : text;
            add(content, active && !line.detail ? TUI_ACCENT : line.detail || line.row === undefined ? TUI_MUTED : TUI_TEXT, active ? TUI_ELEMENT : TUI_PANEL);
        }
        if (h > 2) add("", TUI_TEXT);
        if (h > 3) add(` ${fit("enter open · esc back · ↑↓ move · p path", Math.max(0, w - 2))}`, TUI_MUTED);
    }
    const view: RightPanePickerView = {
        surface,
        update(next) {
            const id = rows[selected]?.id;
            rows = next.slice(0, RIGHT_PANE_PICKER_LIMIT * 3 + 1);
            const index = rows.findIndex((row) => row.id === id);
            selected = index < 0 ? Math.min(selected, Math.max(0, rows.length - 1)) : index;
            draw();
        },
        move(direction) {
            selected = Math.max(0, Math.min(rows.length - 1, selected + (direction === "down" ? 1 : -1)));
            draw();
        },
        select() { return destroyed ? undefined : rows[selected]?.id; },
        click(x, y) {
            if (destroyed || x < 0 || x >= width || y < 0 || y >= height || !Number.isInteger(x) || !Number.isInteger(y)) return undefined;
            const index = hitRows[y];
            if (index === undefined) return undefined;
            selected = index;
            const id = rows[index]?.id;
            draw();
            return id;
        },
        resize(nextWidth, nextHeight) {
            if (width === nextWidth && height === nextHeight) return;
            width = nextWidth;
            height = nextHeight;
            draw();
        },
        destroy() { if (!destroyed) { destroyed = true; surface.destroy(); } },
    };
    draw();
    return view;
}

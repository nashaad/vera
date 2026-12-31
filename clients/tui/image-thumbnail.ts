import { BoxRenderable, type CliRenderer, type MouseEvent } from "@opentui/core";

import { renderTuiImagePreview } from "./main/right-pane-image.ts";

export const TUI_THUMBNAIL_COLUMNS = 16;
export const TUI_THUMBNAIL_ROWS = 5;
export const TUI_THUMBNAIL_GAP_COLUMNS = 2;
export const TUI_THUMBNAIL_GAP_ROWS = 1;

export interface TuiThumbnailOptions {
    readonly id: string;
    readonly load: (wanted: () => boolean) => Promise<Buffer | undefined>;
    readonly onOpen: () => void;
}

export function createTuiThumbnailRow(renderer: CliRenderer, id: string): BoxRenderable {
    return new BoxRenderable(renderer, {
        id,
        width: "100%",
        flexDirection: "row",
        flexWrap: "wrap",
        flexShrink: 0,
        columnGap: TUI_THUMBNAIL_GAP_COLUMNS,
        rowGap: TUI_THUMBNAIL_GAP_ROWS,
    });
}

export function tuiThumbnailRowHeight(count: number, width: number): number {
    if (count <= 0) return 0;
    const perRow = Math.max(1, Math.floor(
        (width + TUI_THUMBNAIL_GAP_COLUMNS) / (TUI_THUMBNAIL_COLUMNS + TUI_THUMBNAIL_GAP_COLUMNS),
    ));
    const rows = Math.ceil(count / perRow);
    return rows * TUI_THUMBNAIL_ROWS + (rows - 1) * TUI_THUMBNAIL_GAP_ROWS;
}

/** A fixed-size box that fetches its picture the first time it is drawn. */
export function createTuiThumbnail(renderer: CliRenderer, options: TuiThumbnailOptions): BoxRenderable {
    let requested = false;
    const box: BoxRenderable = new BoxRenderable(renderer, {
        id: options.id,
        width: TUI_THUMBNAIL_COLUMNS,
        height: TUI_THUMBNAIL_ROWS,
        flexShrink: 0,
        overflow: "hidden",
        renderBefore: () => {
            if (requested) return;
            requested = true;
            queueMicrotask(() => void fill(renderer, box, options));
        },
        onMouseUp: (event: MouseEvent) => {
            if (renderer.getSelection()?.getSelectedText()) return;
            event.preventDefault();
            event.stopPropagation();
            options.onOpen();
        },
    });
    return box;
}

async function fill(renderer: CliRenderer, box: BoxRenderable, options: TuiThumbnailOptions): Promise<void> {
    const wanted = () => !box.isDestroyed;
    try {
        const bytes = await options.load(wanted);
        if (!wanted()) return;
        if (bytes === undefined) {
            box.visible = false;
            return;
        }
        const preview = await renderTuiImagePreview(renderer, bytes, TUI_THUMBNAIL_COLUMNS, TUI_THUMBNAIL_ROWS);
        if (!wanted()) preview.node.destroy();
        else box.add(preview.node);
    } catch {
        if (wanted()) box.visible = false;
    } finally {
        renderer.requestRender();
    }
}

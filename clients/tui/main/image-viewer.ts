// The large view over the transcript. It owns the keyboard and paste while it is open.

import { BoxRenderable, CliRenderEvents, TextRenderable, type KeyEvent, type PasteEvent } from "@opentui/core";

import { parseRawInputEvent } from "../interrupt.ts";
import type { TuiImageLoader, TuiImageSource } from "../image-loader.ts";
import { TUI_MUTED, TUI_TEXT } from "../state.ts";
import { focusActiveSurface } from "../main.ts";
import { renderTuiImagePreview } from "./right-pane-image.ts";
import type { TuiRuntime } from "./runtime.ts";

export interface TuiViewerImage {
    readonly id: string;
    readonly name: string;
}

export interface TuiImageViewerRequest {
    readonly source: TuiImageSource;
    readonly images: readonly TuiViewerImage[];
    readonly index: number;
    readonly onClose?: () => void;
}

interface OpenViewer extends TuiImageViewerRequest {
    index: number;
    load: number;
    readonly loader: TuiImageLoader;
    readonly mainClient: TuiRuntime["client"];
    space: BoxRenderable;
    readonly panel: BoxRenderable;
    readonly title: TextRenderable;
    readonly stage: BoxRenderable;
    readonly onResize: () => void;
    resizeTimer?: ReturnType<typeof setTimeout>;
}

// The new layout is known only after the frame that follows a resize.
const RESIZE_SETTLE_MS = 100;

// Longer than the delay before a held key starts to repeat.
const ESCAPE_REPEAT_MS = 700;

const viewers = new WeakMap<TuiRuntime, OpenViewer>();
// When Escape last closed the view or repeated after closing it.
const closingEscapes = new WeakMap<TuiRuntime, number>();

export function imageViewerOpen(rt: TuiRuntime): boolean {
    return viewers.has(rt);
}

export function openImageViewer(rt: TuiRuntime, loader: TuiImageLoader, request: TuiImageViewerRequest): void {
    closeImageViewer(rt);
    // A narrow terminal can give the whole width to the side pane, hiding the transcript.
    const parent = rt.sidebar.isShown() && rt.sidebar.layout() === "sidebar" ? rt.app : rt.upper;
    const panel = new BoxRenderable(rt.renderer, {
        id: "image-viewer",
        position: "absolute",
        left: 0,
        top: 0,
        width: "100%",
        height: "100%",
        zIndex: 50,
        flexDirection: "column",
        gap: 1,
        paddingTop: 1,
        paddingBottom: 1,
        paddingLeft: 2,
        paddingRight: 2,
        backgroundColor: rt.theme.background,
        onMouseUp: (event) => {
            event.preventDefault();
            event.stopPropagation();
            closeImageViewer(rt);
        },
    });
    const title = new TextRenderable(rt.renderer, {
        id: "image-viewer-title", content: "", fg: TUI_TEXT, height: 1, flexShrink: 0, selectable: false,
    });
    const stage = new BoxRenderable(rt.renderer, {
        id: "image-viewer-stage", flexGrow: 1, alignItems: "center", justifyContent: "center", overflow: "hidden",
    });
    const help = new TextRenderable(rt.renderer, {
        id: "image-viewer-help",
        content: request.images.length > 1 ? "←/→ previous and next · esc or click closes" : "esc or click closes",
        fg: TUI_MUTED,
        height: 1,
        flexShrink: 0,
        selectable: false,
    });
    panel.add(title);
    panel.add(stage);
    panel.add(help);
    parent.add(panel);
    const viewer: OpenViewer = {
        ...request, load: 0, loader, mainClient: rt.client, space: parent, panel, title, stage,
        onResize: () => {
            clearTimeout(viewer.resizeTimer);
            viewer.resizeTimer = setTimeout(() => void showImage(rt), RESIZE_SETTLE_MS);
        },
    };
    viewers.set(rt, viewer);
    rt.renderer.on(CliRenderEvents.RESIZE, viewer.onResize);
    void showImage(rt);
}

export function closeImageViewer(rt: TuiRuntime): void {
    const viewer = viewers.get(rt);
    if (viewer === undefined) return;
    viewers.delete(rt);
    clearTimeout(viewer.resizeTimer);
    rt.renderer.off(CliRenderEvents.RESIZE, viewer.onResize);
    if (!viewer.panel.isDestroyed) viewer.panel.destroyRecursively();
    // The click that opened the view moved focus off the composer.
    if (!rt.shuttingDown) {
        focusActiveSurface(rt);
        viewer.onClose?.();
    }
    rt.renderer.requestRender();
}

/** Closes the view when the screen moves to another session. */
export function closeImageViewerIfSessionChanged(rt: TuiRuntime): void {
    const viewer = viewers.get(rt);
    if (viewer !== undefined && viewer.mainClient !== rt.client) closeImageViewer(rt);
}

/** A request dims the app and draws its card over the transcript, so the view moves above both. */
export function raiseImageViewer(rt: TuiRuntime): void {
    const viewer = viewers.get(rt);
    if (viewer === undefined || viewer.space === rt.app) return;
    viewer.space = rt.app;
    rt.app.add(viewer.panel);
    viewer.onResize();
}

/** True when the view is open. The paste then goes nowhere. */
export function handleImageViewerPaste(rt: TuiRuntime, event: PasteEvent): boolean {
    if (!viewers.has(rt)) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
}

/** True when the key was taken. Only the interrupt chord passes through. */
export function handleImageViewerKey(rt: TuiRuntime, key: KeyEvent): boolean {
    const viewer = viewers.get(rt);
    if (viewer === undefined) return swallowRepeatedEscape(rt, key);
    const plain = !key.ctrl && !key.meta && !key.super && !key.hyper;
    if (key.name !== "escape" && parseRawInputEvent(key)?.type === "interrupt") return false;
    key.preventDefault();
    key.stopPropagation();
    if (!plain) return true;
    if (key.name === "escape") {
        closingEscapes.set(rt, Date.now());
        closeImageViewer(rt);
    }
    const step = key.name === "left" ? -1 : key.name === "right" ? 1 : 0;
    const next = viewer.index + step;
    if (step !== 0 && next >= 0 && next < viewer.images.length) {
        viewer.index = next;
        void showImage(rt);
    }
    return true;
}

// Terminals without key release events send a held Escape as further presses.
function swallowRepeatedEscape(rt: TuiRuntime, key: KeyEvent): boolean {
    const last = closingEscapes.get(rt);
    if (last === undefined) return false;
    const now = Date.now();
    if (key.name !== "escape" || (now - last >= ESCAPE_REPEAT_MS && key.repeated !== true)) {
        closingEscapes.delete(rt);
        return false;
    }
    closingEscapes.set(rt, now);
    key.preventDefault();
    key.stopPropagation();
    return true;
}

async function showImage(rt: TuiRuntime): Promise<void> {
    const viewer = viewers.get(rt);
    const image = viewer?.images[viewer.index];
    if (viewer === undefined || image === undefined) return;
    const load = ++viewer.load;
    const current = () => viewers.get(rt) === viewer && viewer.load === load;
    viewer.title.content = `Image ${viewer.index + 1} of ${viewer.images.length}  ${image.name}`;
    showStageText(rt, viewer, "Loading…");
    try {
        const bytes = await viewer.loader.full(viewer.source, image.id, current);
        if (!current()) return;
        if (bytes === undefined) {
            showStageText(rt, viewer, "This image could not be loaded.");
            return;
        }
        // The panel fills its parent, which is already laid out. It holds padding, title, help and gaps.
        const preview = await renderTuiImagePreview(
            rt.renderer,
            bytes,
            Math.max(1, viewer.space.width - 4),
            Math.max(1, viewer.space.height - 6),
        );
        if (!current()) {
            preview.node.destroy();
            return;
        }
        clearStage(viewer);
        viewer.stage.add(preview.node);
    } catch {
        if (current()) showStageText(rt, viewer, "This image cannot be shown in this terminal.");
    }
    rt.renderer.requestRender();
}

function clearStage(viewer: OpenViewer): void {
    for (const child of [...viewer.stage.getChildren()]) child.destroyRecursively();
}

function showStageText(rt: TuiRuntime, viewer: OpenViewer, text: string): void {
    clearStage(viewer);
    viewer.stage.add(new TextRenderable(rt.renderer, { content: text, fg: TUI_MUTED, selectable: false }));
    rt.renderer.requestRender();
}

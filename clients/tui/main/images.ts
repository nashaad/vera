// Places image thumbnails in transcripts and above composers, and opens the large view.

import type { BoxRenderable } from "@opentui/core";

import { TuiImageLoader, tuiImageSourceCanRead, type TuiImageSource } from "../image-loader.ts";
import {
    createTuiThumbnail,
    createTuiThumbnailRow,
    tuiThumbnailRowHeight,
} from "../image-thumbnail.ts";
import type { TuiTranscriptEntry } from "../state.ts";
import { tuiUserEntryBody } from "../user-entry.ts";
import { composerContextForClient, mainComposerContext, type TuiComposerContext } from "./composer-context.ts";
import { imageViewerOpen, openImageViewer, type TuiImageViewerRequest, type TuiViewerImage } from "./image-viewer.ts";
import { terminalShowsImagePreview } from "./right-pane-image.ts";
import type { TuiRuntime } from "./runtime.ts";

interface ComposerStrip {
    readonly row: BoxRenderable;
    shown: string;
}

interface ImageState {
    readonly loader: TuiImageLoader;
    main?: ComposerStrip;
    side?: ComposerStrip;
}

const states = new WeakMap<TuiRuntime, ImageState>();

function imageState(rt: TuiRuntime): ImageState {
    let state = states.get(rt);
    if (state === undefined) {
        state = { loader: new TuiImageLoader() };
        states.set(rt, state);
    }
    return state;
}

export function disposeImages(rt: TuiRuntime): void {
    states.get(rt)?.loader.dispose();
}

export function imagesShownFor(rt: TuiRuntime, source: TuiImageSource | undefined): boolean {
    return source !== undefined
        && tuiImageSourceCanRead(source)
        && terminalShowsImagePreview(rt.renderer);
}

function entryImages(entry: TuiTranscriptEntry): readonly TuiViewerImage[] {
    if (entry.kind === "diff") return [];
    return (entry.attachmentIds ?? []).map((id, index) => ({
        id,
        name: entry.attachments?.[index] ?? "attached image",
    }));
}

function pendingViewerImages(context: TuiComposerContext | undefined): readonly TuiViewerImage[] {
    return (context?.pendingImages ?? []).flatMap((image) =>
        image.id === undefined ? [] : [{ id: image.id, name: image.name ?? "attached image" }]);
}

export function userEntryThumbnailRows(rt: TuiRuntime, entry: TuiTranscriptEntry, width: number): number {
    const count = entryImages(entry).length;
    if (count === 0 || !imagesShownFor(rt, rt.client)) return 0;
    // One blank row separates the thumbnails from the labels above.
    return 1 + tuiThumbnailRowHeight(count, width);
}

/** `rt` is the runtime of the pane that shows the entry, so a side pane reads through its own client. */
export function attachEntryThumbnails(rt: TuiRuntime, node: BoxRenderable, entry: TuiTranscriptEntry): void {
    const images = entryImages(entry);
    const client = rt.client;
    const body = tuiUserEntryBody(node);
    if (images.length === 0 || body === undefined || !imagesShownFor(rt, client)) return;
    const owner = rt.transcriptEntryOwner ?? rt;
    const { loader } = imageState(owner);
    const row = createTuiThumbnailRow(rt.renderer, `${node.id}-thumbnails`);
    row.marginTop = 1;
    images.forEach((image, position) => {
        row.add(createTuiThumbnail(rt.renderer, {
            id: `${node.id}-thumbnail-${position}`,
            load: (wanted) => loader.thumbnail(client, image.id, wanted),
            onOpen: () => {
                const sent = rt.state.entries.flatMap(entryImages);
                const before = rt.state.entries.slice(0, rt.state.entries.indexOf(entry)).flatMap(entryImages).length;
                const pending = pendingViewerImages(composerContextForClient(owner, client));
                const found = sent.findIndex((item, at) => at >= before && item.id === image.id);
                openViewer(owner, loader, {
                    source: client,
                    images: [...sent, ...pending],
                    index: found >= 0 ? found : Math.max(0, sent.findIndex((item) => item.id === image.id)),
                });
            },
        }));
    });
    body.add(row);
}

// The composer strips give their rows to the large view while it is open.
function openViewer(rt: TuiRuntime, loader: TuiImageLoader, request: TuiImageViewerRequest): void {
    openImageViewer(rt, loader, { ...request, onClose: () => syncComposerImages(rt) });
    syncComposerImages(rt);
}

function createStrip(rt: TuiRuntime, id: string): ComposerStrip {
    const row = createTuiThumbnailRow(rt.renderer, id);
    row.paddingTop = 1;
    row.paddingBottom = 1;
    row.paddingLeft = rt.appearance.composerMarginHorizontal;
    row.visible = false;
    return { row, shown: "" };
}

export function createMainComposerStrip(rt: TuiRuntime): BoxRenderable {
    const state = imageState(rt);
    state.main = createStrip(rt, "composer-thumbnails");
    return state.main.row;
}

export function createSideComposerStrip(rt: TuiRuntime): BoxRenderable {
    const state = imageState(rt);
    state.side = createStrip(rt, "sidebar-composer-thumbnails");
    return state.side.row;
}

export function syncComposerImages(rt: TuiRuntime): void {
    const state = states.get(rt);
    if (state === undefined) return;
    if (state.main !== undefined) {
        syncStrip(rt, state, state.main, mainComposerContext(rt), rt.client);
    }
    if (state.side !== undefined) {
        const client = rt.rightPane.selected?.kind === "chat" ? rt.hostedSidebar.pane?.client : undefined;
        const context = client === undefined ? undefined : composerContextForClient(rt, client);
        syncStrip(rt, state, state.side, context, client);
    }
}

function syncStrip(
    rt: TuiRuntime,
    state: ImageState,
    strip: ComposerStrip,
    context: TuiComposerContext | undefined,
    client: TuiImageSource | undefined,
): void {
    const images = client !== undefined && imagesShownFor(rt, client) ? pendingViewerImages(context) : [];
    const key = images.map((image) => image.id).join(" ");
    strip.row.visible = images.length > 0 && !imageViewerOpen(rt);
    if (strip.shown === key) return;
    strip.shown = key;
    for (const child of [...strip.row.getChildren()]) child.destroyRecursively();
    if (client === undefined) return;
    images.forEach((image, position) => {
        strip.row.add(createTuiThumbnail(rt.renderer, {
            id: `${strip.row.id}-${position}`,
            load: (wanted) => state.loader.thumbnail(client, image.id, wanted),
            onOpen: () => {
                const sessionEntries = client === rt.client
                    ? rt.state.entries
                    : rt.hostedSidebar.pane?.state.state.entries ?? [];
                const sent = sessionEntries.flatMap(entryImages);
                openViewer(rt, state.loader, {
                    source: client,
                    images: [...sent, ...pendingViewerImages(context)],
                    index: sent.length + position,
                });
            },
        }));
    });
}

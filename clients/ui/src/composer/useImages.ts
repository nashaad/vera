import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import type { ImageReply } from "../session/model.ts";
import { attachImageCommand } from "../session/wire.ts";
import {
    baseName,
    IMAGE_LIMIT,
    imageLabel,
    imageState,
    nextImageNumber,
    type ComposerImage,
} from "./images.ts";
import { useComposerDraftValue, type ComposerDraftState } from "./draft-state.ts";
import { freshRequestId } from "./requests.ts";

export interface SessionImages {
    readonly images: readonly ComposerImage[];
    readonly add: (paths: readonly string[]) => readonly ComposerImage[];
    // Puts back images the host already stored for a withdrawn prompt.
    readonly restore: (attachmentIds: readonly string[]) => void;
    readonly remove: (requestId: string) => void;
    readonly clear: () => void;
}

// Each image is attached as soon as it is added; a refused one leaves the composer with the host's reason.
export function useSessionImages(
    send: (line: string) => void,
    replies: readonly ImageReply[],
    onRefused: (reason: string) => void,
    draft: ComposerDraftState,
    attached: boolean,
): SessionImages {
    const [images, setImages] = useComposerDraftValue<readonly ComposerImage[]>(draft, "images", []);
    const held = draft.ref<readonly ComposerImage[]>("imagesHeld", images);
    const sent = useRef(new Set<string>());
    const update = useCallback((next: readonly ComposerImage[]) => {
        held.current = next;
        setImages(next);
    }, [held, setImages]);

    useLayoutEffect(() => {
        const refused: string[] = [];
        let changed = false;
        const kept: ComposerImage[] = [];
        for (const image of held.current) {
            const state = imageState(image, replies);
            if (state.kind === "rejected") {
                refused.push(`${imageLabel(image)}: ${state.error}`);
                changed = true;
            } else if (state.kind === "attached" && image.attachmentId === undefined) {
                kept.push({ requestId: image.requestId, number: image.number, name: image.name, attachmentId: state.attachmentId });
                changed = true;
            } else kept.push(image);
        }
        if (changed) update(kept);
        if (refused.length > 0) onRefused(refused.join(" "));
    }, [held, replies, update, onRefused]);

    useEffect(() => {
        if (!attached) {
            sent.current.clear();
            return;
        }
        for (const image of images) {
            if (image.path === undefined || image.attachmentId !== undefined || sent.current.has(image.requestId)) continue;
            try {
                send(attachImageCommand(image.requestId, image.path));
                sent.current.add(image.requestId);
            } catch {
                // The watch can be released before an attachment reaches it.
            }
        }
    }, [attached, images, send]);

    const add = useCallback((paths: readonly string[]) => {
        const next = [...held.current];
        const added: ComposerImage[] = [];
        for (const path of paths.slice(0, Math.max(0, IMAGE_LIMIT - next.length))) {
            const requestId = freshRequestId("image");
            const image = { requestId, number: nextImageNumber(next), name: baseName(path), path };
            next.push(image);
            added.push(image);
        }
        update(next);
        return added;
    }, [held, update]);
    const restore = useCallback((attachmentIds: readonly string[]) => {
        const next = [...held.current];
        for (const attachmentId of attachmentIds.slice(0, Math.max(0, IMAGE_LIMIT - next.length))) {
            if (next.some((image) => image.attachmentId === attachmentId)) continue;
            const number = nextImageNumber(next);
            next.push({
                requestId: freshRequestId("recalled-image"),
                number,
                name: `Image ${number}`,
                attachmentId,
            });
        }
        update(next);
    }, [update]);
    const remove = useCallback((requestId: string) => {
        update(held.current.filter((image) => image.requestId !== requestId));
    }, [update]);
    const clear = useCallback(() => update([]), [update]);
    return { images, add, restore, remove, clear };
}

export interface DraftImage {
    readonly path: string;
    readonly number: number;
    readonly name: string;
}

// New Chat has no session to attach to yet, so it holds paths and the session attaches them once it opens.
export function addDraftImages(images: readonly DraftImage[], paths: readonly string[]): readonly DraftImage[] {
    const next = [...images];
    for (const path of paths) {
        if (next.length >= IMAGE_LIMIT) break;
        if (next.some((image) => image.path === path)) continue;
        next.push({ path, number: (next.at(-1)?.number ?? 0) + 1, name: baseName(path) });
    }
    return next;
}

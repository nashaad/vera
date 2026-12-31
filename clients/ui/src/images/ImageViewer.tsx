import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { readDataUrl } from "./droppedFiles.ts";
import { imageBlob } from "./imageBytes.ts";
import { ImagesContext, type ImageSource, type ShownImage } from "./ImagesContext.tsx";

// A large data URL given to an <img> stays in memory after the image is gone, so
// a still image is drawn on a canvas from its bytes. Only a GIF needs an <img>,
// to keep moving.
type FullImage =
    | { readonly kind: "still"; readonly bitmap: ImageBitmap }
    | { readonly kind: "moving"; readonly url: string };

async function decodeFullImage(data: string | File): Promise<FullImage | undefined> {
    const moving = typeof data === "string" ? data.startsWith("data:image/gif") : data.type === "image/gif";
    try {
        if (!moving) return { kind: "still", bitmap: await createImageBitmap(imageBlob(data)) };
        const url = typeof data === "string" ? data : await readDataUrl(data);
        return url === undefined ? undefined : { kind: "moving", url };
    } catch {
        return undefined;
    }
}

function releaseFullImage(image: FullImage | undefined): void {
    if (image?.kind === "still") image.bitmap.close();
}

// The full image, held only while it is the one shown.
function useFullImage(source: ImageSource): { readonly image: FullImage | undefined; readonly failed: boolean } {
    const { store } = useContext(ImagesContext);
    const id = source.kind === "attachment" ? source.id : undefined;
    const file = source.kind === "file" ? source.file : undefined;
    const wanted = id ?? file;
    const [loaded, setLoaded] = useState<{ readonly wanted: string | File | undefined; readonly image: FullImage | undefined }>();
    useEffect(() => {
        let current = true;
        let decoded: FullImage | undefined;
        const show = async (data: string | File | undefined): Promise<void> => {
            const image = data === undefined ? undefined : await decodeFullImage(data);
            if (!current) return releaseFullImage(image);
            decoded = image;
            setLoaded({ wanted: id ?? file, image });
        };
        let cancel: (() => void) | undefined;
        if (file !== undefined) void show(file);
        else if (id !== undefined) cancel = store?.read(id, (url) => void show(url));
        return () => {
            current = false;
            cancel?.();
            releaseFullImage(decoded);
            setLoaded(undefined);
        };
    }, [store, id, file]);
    const settled = loaded?.wanted === wanted ? loaded : undefined;
    return { image: settled?.image, failed: settled !== undefined && settled.image === undefined };
}

function StillImage({ bitmap, label }: { readonly bitmap: ImageBitmap; readonly label: string }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const element = canvas.current;
        if (element === null) return undefined;
        element.width = bitmap.width;
        element.height = bitmap.height;
        element.getContext("2d")?.drawImage(bitmap, 0, 0);
        // An empty canvas gives its pixels back at once.
        return () => { element.width = 0; };
    }, [bitmap]);
    return <canvas ref={canvas} className="image-viewer-image" role="img" aria-label={label} />;
}

export interface ImageViewerProps {
    readonly images: readonly ShownImage[];
    readonly index: number;
    readonly onStep: (index: number) => void;
    readonly onClose: () => void;
}

const VIEWER_KEYS = new Set(["Escape", "ArrowLeft", "ArrowRight"]);

export function ImageViewer({ images, index, onStep, onClose }: ImageViewerProps) {
    const image = images[index]!;
    const { image: full, failed } = useFullImage(image.source);
    const overlay = useRef<HTMLDivElement>(null);
    const latest = useRef({ images, index, onStep, onClose });
    latest.current = { images, index, onStep, onClose };

    useEffect(() => {
        const before = document.activeElement as HTMLElement | null;
        overlay.current?.focus();
        let escapeDown = false;
        // These keys stop here, so none of them reaches the session underneath.
        const onKey = (event: KeyboardEvent): void => {
            if (!VIEWER_KEYS.has(event.key)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const { images, index, onStep } = latest.current;
            if (event.key === "Escape") escapeDown = true;
            else if (event.key === "ArrowLeft" && index > 0) onStep(index - 1);
            else if (event.key === "ArrowRight" && index < images.length - 1) onStep(index + 1);
        };
        // Escape closes on release, so a held key cannot repeat into the session.
        const onKeyUp = (event: KeyboardEvent): void => {
            if (event.key !== "Escape" || !escapeDown) return;
            event.stopImmediatePropagation();
            latest.current.onClose();
        };
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("keyup", onKeyUp, true);
        return () => {
            window.removeEventListener("keydown", onKey, true);
            window.removeEventListener("keyup", onKeyUp, true);
            if (before?.isConnected) before.focus({ preventScroll: true });
        };
    }, []);

    return createPortal(
        <div
            ref={overlay}
            className="image-viewer"
            role="dialog"
            aria-modal="true"
            aria-label={image.label}
            tabIndex={-1}
            onClick={(event) => { event.stopPropagation(); onClose(); }}
        >
            {full === undefined ? <p className="image-viewer-note">{failed ? "This image could not be loaded." : "Loading the image."}</p>
                : full.kind === "still" ? <StillImage bitmap={full.bitmap} label={image.label} />
                : <img className="image-viewer-image" src={full.url} alt={image.label} />}
            <p className="image-viewer-note">{images.length > 1 ? `${image.label}, ${index + 1} of ${images.length}` : image.label}</p>
        </div>,
        document.body,
    );
}

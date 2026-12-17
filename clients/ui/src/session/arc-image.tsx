import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import type { ArcImageData } from "../../../../packages/arc/src/images.ts";

export type ArcImageLoader = (name: string) => Promise<ArcImageData | null>;

export const ArcImageLoaderContext = createContext<ArcImageLoader | null>(null);

const arcImagePrefix = "arc-image:";

export function isArcImageHref(href: string): boolean {
    return href.startsWith(arcImagePrefix);
}

export function arcImageName(href: string): string {
    return href.slice(arcImagePrefix.length);
}

// Splits "data:<mime>;base64,<payload>" into bytes and mime type.
export function decodeDataUrl(dataUrl: string): { readonly bytes: Uint8Array<ArrayBuffer>; readonly mime: string } {
    const comma = dataUrl.indexOf(",");
    const mime = dataUrl.slice("data:".length, dataUrl.indexOf(";"));
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { bytes, mime };
}

type LoadState = { readonly status: "loading" } | { readonly status: "ready" } | { readonly status: "failed" };

// Draws the stored image onto a canvas and closes the decoded bitmap right away, so the
// view holds one pixel buffer that unmounting frees. An <img> with a data URL keeps its decoded data after unmount.
export function ArcImage({ href, alt, fallback }: { readonly href: string; readonly alt: string; readonly fallback: ReactNode }) {
    const loader = useContext(ArcImageLoaderContext);
    const name = arcImageName(href);
    const [state, setState] = useState<LoadState>({ status: "loading" });
    const canvasRef = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        if (!loader) return;
        let active = true;
        setState({ status: "loading" });
        loadBitmap(loader, name).then((bitmap) => {
            const canvas = canvasRef.current;
            if (!active || !canvas || !bitmap) { bitmap?.close(); if (active) setState({ status: "failed" }); return; }
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
            bitmap.close();
            setState({ status: "ready" });
        }, () => {
            if (active) setState({ status: "failed" });
        });
        return () => {
            active = false;
            const canvas = canvasRef.current;
            if (canvas) { canvas.width = 0; canvas.height = 0; }
        };
    }, [loader, name]);
    if (!loader) return fallback;
    return <>
        <canvas ref={canvasRef} className="arc-image" role="img" aria-label={alt} hidden={state.status !== "ready"} />
        {state.status === "failed" && <span className="arc-meta">Image unavailable</span>}
        {state.status === "loading" && <span className="arc-meta">Loading image</span>}
    </>;
}

export async function loadBitmap(loader: ArcImageLoader, name: string): Promise<ImageBitmap | null> {
    const image = await loader(name);
    if (!image) return null;
    const { bytes, mime } = decodeDataUrl(image.dataUrl);
    return createImageBitmap(new Blob([bytes], { type: mime }));
}

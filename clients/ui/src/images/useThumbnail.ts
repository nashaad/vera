import { useContext, useEffect, useState, useSyncExternalStore, type RefObject } from "react";

import { ImagesContext, type ImageSource } from "./ImagesContext.tsx";
import type { Thumbnail } from "./imageStore.ts";
import { shrinkImage } from "./shrinkImage.ts";

// How far off screen an image starts loading.
const NEAR_PIXELS = 200;

const fileThumbnails = new WeakMap<File, Promise<string | undefined>>();

function fileThumbnail(file: File): Promise<string | undefined> {
    let small = fileThumbnails.get(file);
    if (small === undefined) {
        small = shrinkImage(file);
        fileThumbnails.set(file, small);
    }
    return small;
}

function useNearScreen(element: RefObject<Element | null>): boolean {
    const [near, setNear] = useState(false);
    useEffect(() => {
        if (typeof IntersectionObserver === "undefined" || element.current === null) {
            setNear(true);
            return undefined;
        }
        const observer = new IntersectionObserver((entries) => setNear(entries.at(-1)?.isIntersecting === true), { rootMargin: `${NEAR_PIXELS}px` });
        observer.observe(element.current);
        return () => observer.disconnect();
    }, [element]);
    return near;
}

const noSubscription = (): (() => void) => () => {};

// The thumbnail's data URL, once the image is on or near the screen and could be loaded.
export function useThumbnail(source: ImageSource | undefined, element: RefObject<Element | null>): string | undefined {
    const { store } = useContext(ImagesContext);
    const near = useNearScreen(element);
    const id = source?.kind === "attachment" ? source.id : undefined;
    const file = source?.kind === "file" ? source.file : undefined;
    const cached = (): Thumbnail | undefined => id === undefined ? undefined : store?.thumbnail(id);
    const stored = useSyncExternalStore(store?.subscribe ?? noSubscription, cached, cached);
    const [local, setLocal] = useState<{ readonly file: File; readonly url: string | undefined }>();
    useEffect(() => {
        if (!near || id === undefined) return undefined;
        return store?.want(id);
    }, [store, id, near]);
    useEffect(() => {
        if (!near || file === undefined) return undefined;
        let current = true;
        void fileThumbnail(file).then((url) => { if (current) setLocal({ file, url }); });
        return () => { current = false; };
    }, [file, near]);
    if (file !== undefined) return local?.file === file ? local.url : undefined;
    return stored?.kind === "ready" ? stored.url : undefined;
}

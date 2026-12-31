import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Block } from "../session/model.ts";
import type { ImageStore } from "./imageStore.ts";
import { ImageViewer } from "./ImageViewer.tsx";

// A file is at hand before the host has stored it; an attachment is read from the host.
export type ImageSource =
    | { readonly kind: "attachment"; readonly id: string }
    | { readonly kind: "file"; readonly file: File };

export interface ShownImage {
    readonly key: string;
    readonly label: string;
    readonly source: ImageSource;
}

export interface Images {
    // Missing where there is no session to read from.
    readonly store: ImageStore | undefined;
    readonly open: (key: string) => void;
    // The composer's images that are not sent yet. Returns the release.
    readonly holdPending: (images: readonly ShownImage[]) => () => void;
}

export const ImagesContext = createContext<Images>({ store: undefined, open: () => {}, holdPending: () => () => {} });

export function sentImageKey(blockKey: string, index: number): string {
    return `sent:${blockKey}:${index}`;
}

function sentImages(blocks: readonly Block[]): readonly ShownImage[] {
    return blocks.flatMap((block) => block.kind !== "user" || block.brief !== undefined ? [] : (block.attachments ?? []).map((image, index) => ({
        key: sentImageKey(block.key, index),
        label: `Image ${index + 1}`,
        source: { kind: "attachment" as const, id: image.id },
    })));
}

export interface ImagesProviderProps {
    readonly store?: ImageStore | undefined;
    readonly blocks?: readonly Block[];
    // The large view closes when its page is hidden.
    readonly visible?: boolean;
    readonly children: ReactNode;
}

export function ImagesProvider({ store, blocks, visible = true, children }: ImagesProviderProps) {
    const [view, setView] = useState<{ readonly images: readonly ShownImage[]; readonly index: number }>();
    const blocksRef = useRef(blocks);
    blocksRef.current = blocks;
    const pending = useRef<readonly ShownImage[]>([]);
    const open = useCallback((key: string) => {
        const images = [...sentImages(blocksRef.current ?? []), ...pending.current];
        const index = images.findIndex((image) => image.key === key);
        if (index >= 0) setView({ images, index });
    }, []);
    const holdPending = useCallback((images: readonly ShownImage[]) => {
        pending.current = images;
        return () => { pending.current = []; };
    }, []);
    useEffect(() => {
        if (!visible) setView(undefined);
    }, [visible]);
    const value = useMemo(() => ({ store, open, holdPending }), [store, open, holdPending]);
    return (
        <ImagesContext.Provider value={value}>
            {children}
            {view === undefined ? null : (
                <ImageViewer
                    images={view.images}
                    index={view.index}
                    onStep={(index) => setView({ images: view.images, index })}
                    onClose={() => setView(undefined)}
                />
            )}
        </ImagesContext.Provider>
    );
}

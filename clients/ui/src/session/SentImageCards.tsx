import { useContext, useRef } from "react";

import { ImageIcon } from "../components/Icons.tsx";
import { ImagesContext, sentImageKey } from "../images/ImagesContext.tsx";
import { useThumbnail } from "../images/useThumbnail.ts";
import type { SentImage } from "./model.ts";

export interface SentImageCardsProps {
    readonly attachments: readonly SentImage[];
    readonly blockKey: string;
}

export function SentImageCards({ attachments, blockKey }: SentImageCardsProps) {
    if (attachments.length === 0) return null;
    return (
        <div className="sent-image-cards">
            {attachments.map((image, index) => (
                <SentImageCard image={image} number={index + 1} viewKey={sentImageKey(blockKey, index)} key={`${image.id}:${index}`} />
            ))}
        </div>
    );
}

function SentImageCard({ image, number, viewKey }: { readonly image: SentImage; readonly number: number; readonly viewKey: string }) {
    const { open } = useContext(ImagesContext);
    const element = useRef<HTMLDivElement>(null);
    const url = useThumbnail({ kind: "attachment", id: image.id }, element);
    const name = image.name?.split(/[\\/]/).pop();
    const label = `Image ${number}`;
    return (
        <div ref={element} className="sent-image-card" data-thumbnail={url !== undefined} title={name || undefined}>
            {url === undefined ? (
                <>
                    <ImageIcon />
                    <span>{label}</span>
                </>
            ) : (
                <button
                    type="button"
                    className="image-thumb"
                    aria-label={`Open ${label}`}
                    // Focus stays where it was, so Escape means the same after the large view closes.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => open(viewKey)}
                >
                    <img src={url} alt={label} />
                </button>
            )}
        </div>
    );
}

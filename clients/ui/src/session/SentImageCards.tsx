import { ImageIcon } from "../components/Icons.tsx";
import type { SentImage } from "./model.ts";

export function SentImageCards({ attachments }: { readonly attachments: readonly SentImage[] }) {
    if (attachments.length === 0) return null;
    return (
        <div className="sent-image-cards">
            {attachments.map((image, index) => {
                const name = image.name?.split(/[\\/]/).pop();
                return (
                    <div className="sent-image-card" key={`${image.id}:${index}`} title={name || undefined}>
                        <ImageIcon />
                        <span>Image {index + 1}</span>
                    </div>
                );
            })}
        </div>
    );
}

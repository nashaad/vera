import { useContext, useEffect, useRef } from "react";

import { ImageIcon, XIcon } from "../components/Icons.tsx";
import { droppedImage, forgetDroppedImage } from "../images/droppedFiles.ts";
import { ImagesContext, type ImageSource, type ShownImage } from "../images/ImagesContext.tsx";
import { useThumbnail } from "../images/useThumbnail.ts";

export interface ImageChip {
    readonly key: string;
    readonly label: string;
    readonly name: string;
    readonly attaching: boolean;
    // Set for an image; a file chip has none and gets no thumbnail.
    readonly image?: { readonly path?: string | undefined; readonly attachmentId?: string | undefined };
}

export interface ImageChipsProps {
    readonly chips: readonly ImageChip[];
    readonly onRemove: (key: string) => void;
}

export function ImageChips({ chips, onRemove }: ImageChipsProps) {
    const { holdPending } = useContext(ImagesContext);
    // The path leaves a chip once the host has the image, so the file is remembered here.
    const files = useRef(new Map<string, HeldFile>());
    const pending: ShownImage[] = [];
    const sources = new Map<string, ImageSource>();
    forgetGoneChips(files.current, chips);
    for (const chip of chips) {
        if (chip.image === undefined) continue;
        const path = chip.image.path;
        const dropped = path === undefined ? undefined : droppedImage(path);
        if (path !== undefined && dropped !== undefined) files.current.set(chip.key, { path, file: dropped });
        const file = files.current.get(chip.key)?.file;
        const id = chip.image.attachmentId;
        const source: ImageSource | undefined = file !== undefined ? { kind: "file", file } : id === undefined ? undefined : { kind: "attachment", id };
        if (source === undefined) continue;
        sources.set(chip.key, source);
        pending.push({ key: pendingKey(chip.key), label: chip.label, source });
    }
    useEffect(() => holdPending(pending));
    if (chips.length === 0) return null;
    return (
        <div className="context-chips attached">
            {chips.map((chip) => <Chip chip={chip} source={sources.get(chip.key)} onRemove={onRemove} key={chip.key} />)}
        </div>
    );
}

interface HeldFile {
    readonly path: string;
    readonly file: File;
}

// A removed or sent chip lets go of its file.
function forgetGoneChips(files: Map<string, HeldFile>, chips: readonly ImageChip[]): void {
    const shown = new Set(chips.map((chip) => chip.key));
    for (const [key, held] of files) {
        if (shown.has(key)) continue;
        files.delete(key);
        forgetDroppedImage(held.path);
    }
}

function pendingKey(chipKey: string): string {
    return `pending:${chipKey}`;
}

interface ChipProps {
    readonly chip: ImageChip;
    readonly source: ImageSource | undefined;
    readonly onRemove: (key: string) => void;
}

function Chip({ chip, source, onRemove }: ChipProps) {
    const { open } = useContext(ImagesContext);
    const element = useRef<HTMLSpanElement>(null);
    const url = useThumbnail(source, element);
    return (
        <span ref={element} className="chip chip-file" title={chip.name} data-attaching={chip.attaching} data-thumbnail={url !== undefined}>
            {url === undefined ? <ImageIcon className="chip-icon" /> : (
                <button
                    type="button"
                    className="image-thumb"
                    aria-label={`Open ${chip.label}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => open(pendingKey(chip.key))}
                >
                    <img src={url} alt={chip.label} />
                </button>
            )}
            <span className="chip-label">{chip.attaching ? `${chip.label}, attaching` : chip.label}</span>
            <button
                type="button"
                className="chip-x"
                title={`Remove ${chip.label}`}
                aria-label={`Remove ${chip.label}`}
                onClick={() => onRemove(chip.key)}
            >
                <XIcon className="chip-x-icon" />
            </button>
        </span>
    );
}

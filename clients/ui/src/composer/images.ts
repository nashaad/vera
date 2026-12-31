import type { ImageReply } from "../session/model.ts";
import { uiPlatform, windowsPastedPaths, windowsPathName } from "../session/windows-paths.ts";

export const IMAGE_LIMIT = 8;

export interface ComposerImage {
    readonly requestId: string;
    // Shown on the chip as "Image N"; numbers keep counting up while the composer holds images.
    readonly number: number;
    readonly name: string;
    readonly path?: string;
    // Set once the host has stored the image.
    readonly attachmentId?: string;
}

export interface ImageAttaching {
    readonly kind: "attaching";
}

export interface ImageReady {
    readonly kind: "attached";
    readonly attachmentId: string;
}

export interface ImageFailed {
    readonly kind: "rejected";
    readonly error: string;
}

export type ImageState = ImageAttaching | ImageReady | ImageFailed;

export function imageState(image: ComposerImage, replies: readonly ImageReply[]): ImageState {
    if (image.attachmentId !== undefined) return { kind: "attached", attachmentId: image.attachmentId };
    const reply = replies.findLast((candidate) => candidate.requestId === image.requestId);
    if (reply === undefined) return { kind: "attaching" };
    return reply.outcome === "attached"
        ? { kind: "attached", attachmentId: reply.attachmentId }
        : { kind: "rejected", error: reply.error };
}

export function attachedId(image: ComposerImage, replies: readonly ImageReply[]): string | undefined {
    const state = imageState(image, replies);
    return state.kind === "attached" ? state.attachmentId : undefined;
}

export function nextImageNumber(images: readonly ComposerImage[]): number {
    return (images.at(-1)?.number ?? 0) + 1;
}

export function imageLabel(image: ComposerImage): string {
    return `Image ${image.number}`;
}

export interface ImagesWaiting {
    readonly kind: "waiting";
}

export interface ImagesReady {
    readonly kind: "ready";
    readonly attachmentIds: readonly string[];
}

// A prompt goes out only once every held image has its attachment id.
export function readyAttachments(images: readonly ComposerImage[], replies: readonly ImageReply[]): ImagesWaiting | ImagesReady {
    const attachmentIds: string[] = [];
    for (const image of images) {
        const state = imageState(image, replies);
        if (state.kind !== "attached") return { kind: "waiting" };
        attachmentIds.push(state.attachmentId);
    }
    return { kind: "ready", attachmentIds };
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp)$/i;

// Text pasted as one line of absolute image paths, with backslash-escaped spaces; empty for anything else.
export function pastedImagePaths(text: string, platform: string = uiPlatform()): readonly string[] {
    if (platform === "win32") return windowsPastedPaths(text).filter((path, _, paths) => paths.every((entry) => IMAGE_EXTENSION.test(entry)));
    const line = text.trim();
    if (line.length === 0 || line.includes("\n")) return [];
    const paths = line.split(/(?<!\\) +/).map((part) => part.replace(/\\(.)/g, "$1"));
    return paths.every((path) => path.startsWith("/") && IMAGE_EXTENSION.test(path)) ? paths : [];
}

export function pastedFilePaths(text: string, platform: string = uiPlatform()): readonly string[] {
    if (platform === "win32") return windowsPastedPaths(text);
    const line = text.trim();
    if (line.length === 0 || line.includes("\n")) return [];
    const paths: string[] = [];
    let current = "";
    let quote = "";
    for (let index = 0; index < line.length; index += 1) {
        const character = line[index]!;
        if (character === "\\" && index + 1 < line.length) current += line[++index];
        else if (quote !== "") {
            if (character === quote) quote = "";
            else current += character;
        } else if (character === "'" || character === '"') quote = character;
        else if (character === " ") {
            if (current.length > 0) paths.push(current);
            current = "";
        } else current += character;
    }
    if (quote !== "") return [];
    if (current.length > 0) paths.push(current);
    if (paths.every((path) => path.startsWith("/"))) return paths;
    return line.startsWith("/") ? [line] : [];
}

export function isImageFile(name: string): boolean {
    return IMAGE_EXTENSION.test(name);
}

export function baseName(path: string, platform: string = uiPlatform()): string {
    if (platform === "win32") return windowsPathName(path, "win32")!;
    return path.split("/").filter((part) => part.length > 0).at(-1) ?? path;
}

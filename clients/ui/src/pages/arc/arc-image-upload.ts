import { ImageRefusal, prepareImage } from "../../../../../packages/markdown-editor/src/image-prepare.ts";
import type { ArcSource } from "./arc-source.ts";

const chunk = 0x8000;

export function isImageFile(file: File): boolean {
    return file.type.startsWith("image/");
}

export async function uploadArcImage(source: Blob, arc: Pick<ArcSource, "putImage">): Promise<string> {
    const prepared = await prepareImage(source);
    const bytes = new Uint8Array(await prepared.blob.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
    }
    const stored = await arc.putImage(btoa(binary));
    return `![](arc-image:${stored.name})`;
}

export function imageFailureMessage(error: unknown): string {
    if (error instanceof ImageRefusal) return error.message;
    if (error instanceof Error && error.message.trim()) return error.message;
    return "The image could not be added.";
}

export const MAX_IMAGES_PER_INSERT = 10;

export interface PickedImages {
    readonly images: readonly File[];
    readonly notImages: number;
    readonly overflow: number;
}

// Keeps the image files in order, counts the rest, and drops images beyond the per-insert cap.
export function pickImageFiles(files: readonly File[]): PickedImages {
    const images = files.filter(isImageFile);
    return {
        images: images.slice(0, MAX_IMAGES_PER_INSERT),
        notImages: files.length - images.length,
        overflow: Math.max(0, images.length - MAX_IMAGES_PER_INSERT),
    };
}

export function pickedNotice(picked: PickedImages): string | undefined {
    const parts: string[] = [];
    if (picked.notImages > 0) parts.push(`${picked.notImages} ${picked.notImages === 1 ? "file was" : "files were"} not PNG, JPEG, GIF or WebP images and was skipped.`);
    if (picked.overflow > 0) parts.push(`Only the first ${MAX_IMAGES_PER_INSERT} images were added.`);
    return parts.length ? parts.join(" ") : undefined;
}

export interface InsertedReference {
    readonly text: string;
    readonly caret: number;
}

// The offset after the word that holds `at`. An offset between spaces, or at either end of the text, is returned as it is.
export function wordEnd(value: string, at: number): number {
    const insideWord = at > 0 && at < value.length && /\S/.test(value[at - 1]!) && /\S/.test(value[at]!);
    if (!insideWord) return at;
    let end = at;
    while (end < value.length && /\S/.test(value[end]!)) end++;
    return end;
}

// Puts the references on their own lines after the cursor. A cursor inside a word moves to the end of that word,
// so text typed around an upload stays whole. With blankLineBefore, the text before them ends in a blank line.
export function insertReferences(
    value: string,
    start: number,
    end: number,
    references: readonly string[],
    blankLineBefore = false,
): InsertedReference {
    let from = Math.min(Math.max(0, start), value.length);
    let to = Math.min(Math.max(end, from), value.length);
    if (from === to) from = to = wordEnd(value, from);
    const before = value.slice(0, from);
    const after = value.slice(to);
    const block = references.join("\n");
    const lead = leadingBreaks(before, blankLineBefore);
    const trail = after.startsWith("\n") ? "" : "\n";
    return { text: before + lead + block + trail + after, caret: from + lead.length + block.length };
}

// Newlines needed before a block so it starts on its own line, and after a blank line when asked.
function leadingBreaks(before: string, blankLineBefore: boolean): string {
    if (before === "") return "";
    const wanted = blankLineBefore ? 2 : 1;
    const present = before.length - before.replace(/\n+$/, "").length;
    return present >= wanted ? "" : "\n".repeat(wanted - present);
}

export interface Range {
    readonly start: number;
    readonly end: number;
}

// Text edited during an upload moves the captured offsets, so the live caret wins once the text differs.
export function insertionRange(captured: { value: string; range: Range }, current: string, live: Range | undefined): Range {
    if (current === captured.value || live === undefined) return captured.range;
    return live;
}

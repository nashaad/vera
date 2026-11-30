import { NotesRefusal } from "./store/refusal.ts";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { newNoteId } from "./ids.ts";
import { safeItemId } from "./image-validation.ts";

export function imageFile(profile: string, item: string): string {
    if (!safeItemId(item)) throw new NotesRefusal("invalid image identifier", 400);
    return join(profile, "images", item);
}

export function newImageId(): string {
    return `img_${newNoteId(Date.now()).slice(5)}`;
}

export async function imageHash(path: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex");
}

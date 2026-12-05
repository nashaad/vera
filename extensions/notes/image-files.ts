import { NotesRefusal } from "./store/refusal.ts";
import { join } from "node:path";
import { safeItemId } from "./image-validation.ts";

export function imageFile(profile: string, item: string): string {
    if (!safeItemId(item)) throw new NotesRefusal("invalid image identifier", 400);
    return join(profile, "images", item);
}

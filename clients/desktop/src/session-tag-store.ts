import { join } from "node:path";

import { MAX_RECENT_SESSION_ICONS, MAX_SESSION_TAGS, parseSessionTags, type SavedSessionTags } from "../../ui/src/protocol/session-tags.ts";
import { JsonFileStore } from "./json-file-store.ts";

const MAX_SESSION_TAGS_BYTES = MAX_SESSION_TAGS * (2 * 256 + 256) + MAX_RECENT_SESSION_ICONS * 256 + 4096;

export function sessionTagsPath(home: string): string {
    return join(home, "machine", "desktop", "session-tags.json");
}

export class SessionTagStore extends JsonFileStore<SavedSessionTags> {
    constructor(path: string) {
        super(path, MAX_SESSION_TAGS_BYTES, parseSessionTags, (text) => Buffer.byteLength(text, "utf8"));
    }
}

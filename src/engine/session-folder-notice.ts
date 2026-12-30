// Tells the model about folders the user added or removed, once per change.

import type { UserMessage } from "../model/types.ts";
import type { SessionFolderChange } from "../store/session-folders.ts";
import type { SessionStore } from "../store/session-store.ts";

export async function announceFolderChanges(
    store: SessionStore,
    commit: (message: UserMessage) => Promise<{ readonly id: string }>,
): Promise<void> {
    for (const change of await store.unannouncedFolderChanges()) {
        const message = await commit(folderChangeMessage(change));
        await store.markFolderChangeAnnounced(change.id, message.id);
    }
}

function folderChangeMessage({ path, change }: SessionFolderChange): UserMessage {
    const text = change === "added"
        ? `The user added ${path} to this session's folders.`
        : `The user removed ${path} from this session's folders.`;
    return { role: "user", internal: true, content: [{ type: "text", text }] };
}

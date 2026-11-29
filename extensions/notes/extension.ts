import { join } from "node:path";
import type { VeraExtensionApi } from "../../src/sdk/extensions.ts";
import { NotesStore, PURGE_BATCH_SIZE } from "./store.ts";

const PURGE_INTERVAL_MS = 60 * 60 * 1000;

export function activate(vera: VeraExtensionApi): void {
    const store = NotesStore.open(join(vera.storage.profile, "notes.db"));
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const purge = (): void => {
        let delay = PURGE_INTERVAL_MS;
        try {
            if (store.purgeDeleted() === PURGE_BATCH_SIZE) delay = 0;
        } catch (error) {
            console.error("Notes cleanup failed:", error);
        }
        if (!stopped) {
            timer = setTimeout(purge, delay);
            timer.unref();
        }
    };
    vera.onDispose(() => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        store.close();
    });
    purge();
}

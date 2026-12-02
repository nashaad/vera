import type { VeraExtensionApi } from "../../src/sdk/extensions.ts";
import type { NotesRuntime } from "./runtime.ts";

const REQUESTS = [
    "image-upload-start", "image-upload-image", "image-upload-abort", "image-upload-finish",
    "image-upload-result", "image-lookup", "export-meta", "export-links", "export-chunk", "export-close",
    "library", "discover", "list", "read", "head", "changes", "save", "create", "rename", "delete", "resolve-link",
    "backlinks", "broken-links", "block-id", "restore-block", "history", "revision", "restore",
    "conflicts", "resolve",
] as const;

export type NotesRequestName = (typeof REQUESTS)[number];

export function activate(vera: VeraExtensionApi): void {
    let opened: NotesRuntime | undefined;
    let opening: Promise<NotesRuntime> | undefined;
    let disposed = false;

    function open(): Promise<NotesRuntime> {
        if (opening === undefined) {
            opening = import("./runtime.ts").then(({ openNotes }) => {
                if (disposed) throw new Error("Notes extension is closed");
                opened = openNotes(vera.storage.profile);
                return opened;
            }).catch((error: unknown) => {
                opening = undefined;
                throw error;
            });
        }
        return opening;
    }

    for (const name of REQUESTS) {
        vera.requests.handle(name, (payload, context) => {
            if (opened !== undefined) return opened.handle(name, payload, context);
            return open().then((runtime) => runtime.handle(name, payload, context));
        });
    }
    vera.onDispose(() => {
        disposed = true;
        opened?.dispose();
        opened = undefined;
    });
}

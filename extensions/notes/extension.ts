import type { VeraExtensionApi, VeraExtensionRequestContext } from "../../src/sdk/extensions.ts";
import { NotesProcess } from "./notes-process.ts";
import { parseNotesView, readNotesView, writeNotesView } from "./view-preference.ts";
import { NOTES_REQUESTS } from "./request-names.ts";
import { registerNotesTools } from "./tools/index.ts";

export type { NotesRequestName } from "./request-names.ts";

export function activate(vera: VeraExtensionApi): void {
    let notes: NotesProcess | undefined;
    let closed = false;
    const process = (): NotesProcess => {
        if (closed) throw new Error("Notes extension is closed");
        return notes ??= new NotesProcess({ profile: vera.storage.profile });
    };
    for (const name of NOTES_REQUESTS) {
        vera.requests.handle(name, async (payload, context) => await process().request(name, payload, context));
    }
    registerNotesTools(vera, process);
    vera.requests.handle("endpoint", async (_payload, context) => {
        if (!fromNotesPage(context)) throw new Error("The Notes endpoint is only for Notes pages");
        const endpoint = await process().endpoint(context);
        return { url: endpoint.url, token: endpoint.token };
    });
    // The app's Settings page reads and writes the view here; an empty payload only reads.
    vera.requests.handle("view", async payload => {
        const view = (payload as { view?: unknown } | null)?.view;
        if (view !== undefined) writeNotesView(vera.storage.profile, parseNotesView(view));
        return { view: readNotesView(vera.storage.profile) };
    });
    vera.onDispose(async () => {
        closed = true;
        await notes?.dispose();
    });
}

function fromNotesPage(context: VeraExtensionRequestContext | undefined): boolean {
    const origin = context?.origin;
    return origin?.kind === "extension-page" && origin.extensionId === "vera.notes";
}

import { join } from "node:path";
import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import { NotesStore } from "./store.ts";

const preview = new URL("../../dev/notes-preview/", import.meta.url);

export function activatePage(page: VeraAnnexPageApi): () => void {
    let store: NotesStore | undefined;
    let id: string;
    let version = 0;
    page.route("editor", () => new Response(Bun.file(new URL("live.html", preview))));
    for (const route of ["state", "history", "save", "resolve", "restore"]) {
        page.route(route, async (request, url) => {
            if (route === "save" || route === "resolve" || route === "restore") {
                if (request.method !== "POST" || request.headers.get("origin") !== url.origin || request.headers.get("content-type") !== "application/json") {
                    return new Response(null, { status: 403 });
                }
            } else if (request.method !== "GET") return new Response(null, { status: 405 });
            if (!store) {
                const text = await Bun.file(new URL("kitchen-sink.md", preview)).text();
                store ??= NotesStore.open(join(page.storage.profile, "editor-preview.sqlite"));
                id = store.list({limit: 1}).notes[0]?.id ?? store.create({ title: "Crow field notes", text, author: "person" }).id;
            }
            if (route === "state") return Response.json({ ...store.read(id), version, conflicts: store.conflicts(id, {state:"open"}).conflicts });
            if (route === "history") return Response.json(store.history(id).revisions);
            try {
                const data = await request.json();
                const result = route === "save"
                    ? store.save({ id, baseRev: data.baseRev, text: data.text, author: "person" })
                    : route === "restore"
                        ? store.restore({ id, rev: data.rev, author: "person" })
                        : store.resolve({ conflict: data.conflict, choice: data.choice, author: "person" });
                version++;
                return Response.json(result);
            } catch (error) {
                return Response.json({error: error instanceof Error ? error.message : "Save failed"}, {status:409});
            }
        });
    }
    return () => store?.close();
}

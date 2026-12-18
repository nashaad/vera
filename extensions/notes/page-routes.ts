import { fileURLToPath } from "node:url";

import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { installImageRoutes } from "./page-images.ts";
import { parseEditorPreference, readEditorPreference, writeEditorPreference } from "./editor-preferences.ts";
import { parseNotesView, readNotesView, writeNotesView } from "./view-preference.ts";
import { parseNoteWidthPreference, readNoteWidthPreference, writeNoteWidthPreference } from "./note-width-preference.ts";
import { parseDiscoveryLayout, readDiscoveryLayout, writeDiscoveryLayout } from "./discovery-layout.ts";
import { createPageBundle } from "./page-bundle.ts";
import { decodePageRefusal } from "./page-refusal.ts";
import { notesClient } from "./notes-client.ts";
import { MAX_NOTE_BYTES } from "./limits.ts";
import { SEARCH_LIMIT_MESSAGE } from "./search-query.ts";

const MAX_PREFERENCE_BYTES = 4096;
const MAX_LIST_BYTES = 16 * 1024;
const MAX_TARGET_REQUEST_BYTES = 6 * MAX_NOTE_BYTES + 16 * 1024;

class BodyTooLarge extends Error {}

async function jsonBody(request: Request, limit: number): Promise<unknown> {
    if (request.body === null) throw new SyntaxError("missing body");
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const result = await reader.read();
            if (result.done) break;
            size += result.value.byteLength;
            if (size > limit) {
                void reader.cancel().catch(() => {});
                throw new BodyTooLarge("body too large");
            }
            chunks.push(result.value);
        }
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export function activatePage(page: VeraAnnexPageApi): () => Promise<void> {
    installImageRoutes(page);
    page.route("editor", () => new Response(Bun.file(new URL("./editor.html", import.meta.url)), {
        headers: { "content-type": "text/html; charset=utf-8" },
    }));
    page.route("editors", (request, url) => {
        if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
        const offset = url.searchParams.get("offset") ?? "0";
        const limit = url.searchParams.get("limit") ?? "50";
        if (!/^\d+$/.test(offset) || !/^\d+$/.test(limit)) return new Response("invalid pagination", { status: 400 });
        try {
            return Response.json(page.editors.list({ offset: Number(offset), limit: Number(limit) }));
        } catch {
            return new Response("invalid pagination", { status: 400 });
        }
    });
    page.route("view-preference", async (request) => {
        if (request.method === "GET") return Response.json({ view: readNotesView(page.storage.profile) });
        if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
        let view;
        try {
            view = parseNotesView(((await jsonBody(request, MAX_PREFERENCE_BYTES)) as { view?: unknown }).view);
        } catch {
            return new Response("invalid Notes view", { status: 400 });
        }
        try {
            writeNotesView(page.storage.profile, view);
            return Response.json({ view });
        } catch {
            return new Response("could not save the Notes view", { status: 500 });
        }
    });
    page.route("note-width", async (request) => {
        if (request.method === "GET") {
            try {
                return Response.json(readNoteWidthPreference(page.storage.profile));
            } catch {
                return new Response("could not read note width preference", { status: 500 });
            }
        }
        if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
        let preference;
        try {
            preference = parseNoteWidthPreference(await jsonBody(request, MAX_PREFERENCE_BYTES));
        } catch {
            return new Response("invalid note width preference", { status: 400 });
        }
        try {
            writeNoteWidthPreference(page.storage.profile, preference);
            return Response.json(preference);
        } catch {
            return new Response("could not save note width preference", { status: 500 });
        }
    });
    page.route("discovery-layout", async (request) => {
        if (request.method === "GET") return Response.json(readDiscoveryLayout(page.storage.profile));
        if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
        let layout;
        try {
            layout = parseDiscoveryLayout(await jsonBody(request, MAX_PREFERENCE_BYTES));
        } catch {
            return new Response("invalid Discovery layout", { status: 400 });
        }
        try {
            writeDiscoveryLayout(page.storage.profile, layout);
            return Response.json(layout);
        } catch {
            return new Response("could not save the Discovery layout", { status: 500 });
        }
    });
    page.route("editor-default", async (request) => {
        if (request.method === "GET") {
            try {
                return Response.json({ editor: readEditorPreference(page.storage.profile) });
            } catch {
                return new Response("could not read editor preference", { status: 500 });
            }
        }
        if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
        let editor;
        try {
            editor = parseEditorPreference(await jsonBody(request, MAX_PREFERENCE_BYTES));
        } catch {
            return new Response("invalid editor preference", { status: 400 });
        }
        try {
            writeEditorPreference(page.storage.profile, editor);
            return Response.json({ editor });
        } catch {
            return new Response("could not save editor preference", { status: 500 });
        }
    });
    for (const name of [
        "library", "discover", "list", "head", "changes", "save", "create", "rename", "delete", "trash",
        "history", "revision", "restore", "conflicts", "resolve",
        "resolve-link", "backlinks", "suggest-titles", "broken-links", "block-id", "restore-block",
    ]) {
        page.route(name, async (request) => {
            if (request.method !== "POST") return Response.json({ error: "use POST" }, { status: 405 });
            let payload: JsonValue;
            try {
                payload = ((name === "list" || name === "discover" || name === "library") ? await jsonBody(request, MAX_LIST_BYTES)
                    : name === "resolve-link" ? await jsonBody(request, MAX_TARGET_REQUEST_BYTES)
                    : await request.json()) as JsonValue;
            } catch (error) {
                const message = error instanceof BodyTooLarge && name === "list" ? SEARCH_LIMIT_MESSAGE
                    : error instanceof BodyTooLarge ? "Link target exceeds the 1 MiB note limit."
                    : error instanceof Error && error.message ? error.message : "Notes request failed.";
                return Response.json({ error: message }, {
                    status: error instanceof SyntaxError || error instanceof BodyTooLarge ? 400 : 500,
                    headers: { "cache-control": "no-store" },
                });
            }
            try {
                const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
                const result = await notesClient(page).request(name, payload, signal);
                const refusal = decodePageRefusal(result);
                if (refusal !== undefined) return Response.json({ error: refusal.message }, {
                    status: refusal.status,
                    headers: { "cache-control": "no-store" },
                });
                const errorCode = (name === "resolve" || name === "block-id") && result !== null && typeof result === "object" && "error" in result
                    ? result.error : undefined;
                const status = name === "resolve" && errorCode === "conflict_not_found" ? 404
                    : errorCode === "paragraph_changed" || (name === "resolve" && (errorCode === "conflict_unanchored" || errorCode === "conflict_already_resolved")) ? 409 : 200;
                return Response.json(result, {
                    status,
                    headers: { "cache-control": "no-store" },
                });
            } catch (error) {
                const message = error instanceof Error && error.message ? error.message : "Notes request failed.";
                return Response.json({ error: message }, {
                    status: 500,
                    headers: { "cache-control": "no-store" },
                });
            }
        });
    }
    const bundle = createPageBundle("notes", fileURLToPath(new URL("./browser/main.ts", import.meta.url)), () => page.storage.profile);
    page.route("bundle", request => bundle.respond(request));
    return () => bundle.dispose();
}

import { fileURLToPath } from "node:url";

import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { installImageRoutes } from "./page-images.ts";
import { parseEditorPreference, readEditorPreference, writeEditorPreference } from "./editor-preferences.ts";

const MAX_PREFERENCE_BYTES = 4096;

async function preferenceBody(request: Request): Promise<unknown> {
    if (request.body === null) throw new Error("missing body");
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const result = await reader.read();
            if (result.done) break;
            size += result.value.byteLength;
            if (size > MAX_PREFERENCE_BYTES) {
                void reader.cancel();
                throw new Error("body too large");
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

export function activatePage(page: VeraAnnexPageApi): void {
    installImageRoutes(page);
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
            editor = parseEditorPreference(await preferenceBody(request));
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
        "list", "head", "changes", "save", "create", "rename", "delete",
        "history", "revision", "restore", "conflicts", "resolve",
        "resolve-link", "backlinks", "broken-links", "block-id", "restore-block",
    ]) {
        page.route(name, async (request) => {
            if (request.method !== "POST") return Response.json({ error: "use POST" }, { status: 405 });
            try {
                const payload = await request.json() as JsonValue;
                const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
                const result = await page.host.request(name, payload, signal);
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
    let bundle: Promise<string> | undefined;
    page.route("bundle", async () => {
        bundle ??= buildBundle().catch((error: unknown) => {
            bundle = undefined;
            throw error;
        });
        return new Response(await bundle, {
            headers: {
                "content-type": "text/javascript; charset=utf-8",
                "cache-control": "no-store",
            },
        });
    });
}

async function buildBundle(): Promise<string> {
    const result = await Bun.build({
        entrypoints: [fileURLToPath(new URL("./browser/main.ts", import.meta.url))],
        target: "browser",
        format: "esm",
        splitting: false,
    });
    if (!result.success) {
        throw new Error(result.logs.map(String).join("\n") || "Notes bundle failed");
    }
    const output = result.outputs[0];
    if (output === undefined || result.outputs.length !== 1) {
        throw new Error("Notes bundle did not produce one output");
    }
    return output.text();
}

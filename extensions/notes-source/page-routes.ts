import { fileURLToPath } from "node:url";
import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { createPageBundle } from "../notes/page-bundle.ts";

export function activatePage(page: VeraAnnexPageApi): () => Promise<void> {
    for (const name of ["read", "head", "changes", "save"]) {
        page.route(name, async request => {
            if (request.method !== "POST") return new Response("Use POST", { status: 405 });
            try {
                const payload = await request.json() as JsonValue;
                return Response.json(await page.host.call("vera.notes", name, payload), { headers: { "cache-control": "no-store" } });
            } catch (error) {
                return Response.json({ error: error instanceof Error ? error.message : "Notes request failed." }, { status: 500 });
            }
        });
    }
    const bundle = createPageBundle("source", fileURLToPath(new URL("./browser/main.ts", import.meta.url)), () => page.storage.profile);
    page.route("bundle", request => bundle.respond(request));
    return () => bundle.dispose();
}

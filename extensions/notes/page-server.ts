import { fileURLToPath } from "node:url";

import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";

export function activatePage(page: VeraAnnexPageApi): void {
    for (const name of [
        "list", "read", "head", "changes", "save", "create", "rename", "delete",
        "history", "revision", "restore", "conflicts", "resolve",
        "resolve-link", "backlinks", "broken-links", "block-id", "restore-block",
    ]) {
        page.route(name, async (request) => {
            if (request.method !== "POST") return Response.json({ error: "use POST" }, { status: 405 });
            try {
                const payload = await request.json() as JsonValue;
                const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
                const result = await page.host.request(name, payload, signal);
                const refused = result !== null && typeof result === "object" && "error" in result
                    && ((name === "block-id" && result.error === "paragraph_changed")
                        || (name === "resolve" && (result.error === "paragraph_changed" || result.error === "conflict_unanchored")));
                return Response.json(result, {
                    status: refused ? 409 : 200,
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

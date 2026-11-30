import { fileURLToPath } from "node:url";
import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";

export function activatePage(page: VeraAnnexPageApi): void {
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
    let bundle: Promise<string> | undefined;
    page.route("bundle", async () => {
        bundle ??= build().catch(error => { bundle = undefined; throw error; });
        return new Response(await bundle, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
    });
}

async function build(): Promise<string> {
    const result = await Bun.build({ entrypoints: [fileURLToPath(new URL("./browser/main.ts", import.meta.url))], target: "browser", format: "esm", splitting: false });
    if (!result.success || result.outputs.length !== 1) throw new Error(result.logs.map(String).join("\n") || "Source bundle failed");
    return result.outputs[0]!.text();
}

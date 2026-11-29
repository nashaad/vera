import { fileURLToPath } from "node:url";

import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";

export function activatePage(page: VeraAnnexPageApi): void {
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

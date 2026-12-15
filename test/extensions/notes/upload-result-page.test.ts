import { expect, test } from "bun:test";
import { installImageRoutes } from "../../../extensions/notes/page-images.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";

test("image routes keep the single-request upload and full-text read without archive endpoints", async () => {
    const routes = new Map<string, VeraAnnexRouteHandler>();
    installImageRoutes({
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
    } as never);
    expect([...routes.keys()].sort()).toEqual(["image", "image-upload", "read"]);
    const url = new URL("http://localhost/read");
    const response = await routes.get("read")!(new Request(url.href), url);
    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "use POST" });
    for (const name of ["upload-start", "upload-finish", "upload-result", "export"]) {
        expect(routes.has(name)).toBe(false);
    }
});

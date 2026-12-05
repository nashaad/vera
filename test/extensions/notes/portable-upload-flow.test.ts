import { expect, test } from "bun:test";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";

test("Notes page registers retained routes but not upload or export routes", async () => {
    const routes = new Map<string, VeraAnnexRouteHandler>();
    const dispose = activatePage({
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
    } as never);
    try {
        for (const name of ["read", "image", "save", "create"]) expect(routes.has(name)).toBe(true);
        for (const name of ["upload-start", "upload-image", "upload-finish", "upload-abort", "export"]) {
            expect(routes.has(name)).toBe(false);
        }
    } finally {
        await dispose();
    }
});

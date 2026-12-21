import { expect, test } from "bun:test";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraPageRouteHandler } from "../../../src/sdk/pages.ts";

test("Notes page registers retained routes but not upload or export routes", async () => {
    const routes = new Map<string, VeraPageRouteHandler>();
    const dispose = activatePage({
        route: (name: string, handler: VeraPageRouteHandler) => routes.set(name, handler),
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

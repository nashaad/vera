import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activatePage } from "../../../extensions/notes/page-routes.ts";
import { DEFAULT_DISCOVERY_LAYOUT } from "../../../extensions/notes/discovery-layout-values.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";

test("the discovery-layout route returns the saved layout, saves a valid one, and refuses the rest", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-discovery-layout-route-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    try {
        activatePage({
            storage: { profile: root, machine: root },
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        } as never);
        const route = routes.get("discovery-layout")!;
        const url = new URL("http://localhost/discovery-layout");
        const get = () => route(new Request(url.href), url);
        const post = (body: string, method = "POST") => route(new Request(url.href, { method, body }), url);

        expect(await (await get()).json()).toEqual(DEFAULT_DISCOVERY_LAYOUT);
        const saved = { ...DEFAULT_DISCOVERY_LAYOUT, treeWidth: 300, arrange: "side" };
        const response = await post(JSON.stringify(saved));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(saved);
        expect(await (await get()).json()).toEqual(saved);

        expect((await post("{not json")).status).toBe(400);
        expect((await post(JSON.stringify({ ...saved, showTree: false, showList: false }))).status).toBe(400);
        expect((await post(JSON.stringify({ ...saved, extra: true }))).status).toBe(400);
        expect((await get()).status).toBe(200);
        expect(await (await get()).json()).toEqual(saved);
        expect((await route(new Request(url.href, { method: "PUT" }), url)).status).toBe(405);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

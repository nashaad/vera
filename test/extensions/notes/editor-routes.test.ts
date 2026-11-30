import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexEditorPageListOptions, VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";

function pageRoutes(profile: string): Map<string, VeraAnnexRouteHandler> {
    const routes = new Map<string, VeraAnnexRouteHandler>();
    activatePage({
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        storage: { profile, machine: profile },
        editors: {
            list: ({ offset = 0, limit = 50 }: VeraAnnexEditorPageListOptions) => {
                if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
                    throw new RangeError("Invalid editor page offset or limit");
                }
                return { pages: [{ extensionId: "crow.editor", pageId: "edit", title: `${offset}:${limit}` }], nextOffset: null };
            },
        },
    } as never);
    return routes;
}

async function request(routes: Map<string, VeraAnnexRouteHandler>, path: string, init?: RequestInit): Promise<Response> {
    const url = new URL(`http://localhost/${path}`);
    return routes.get(url.pathname.slice(1))!(new Request(url.toString(), init), url);
}

test("@core Notes page editor routes list and persist the default across page-server reload", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-editor-routes-"));
    try {
        let routes = pageRoutes(root);
        expect(await (await request(routes, "editors")).json()).toEqual({
            pages: [{ extensionId: "crow.editor", pageId: "edit", title: "0:50" }], nextOffset: null,
        });
        expect(await (await request(routes, "editors?offset=7&limit=10")).json()).toEqual({
            pages: [{ extensionId: "crow.editor", pageId: "edit", title: "7:10" }], nextOffset: null,
        });
        expect(await (await request(routes, "editor-default")).json()).toEqual({ editor: null });
        const editor = { extensionId: "crow.editor", pageId: "edit" };
        const saved = await request(routes, "editor-default", { method: "POST", body: JSON.stringify(editor) });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toEqual({ editor });
        routes = pageRoutes(root);
        expect(await (await request(routes, "editor-default")).json()).toEqual({ editor });
        const reset = await request(routes, "editor-default", { method: "POST", body: "null" });
        expect(await reset.json()).toEqual({ editor: null });
        expect(await (await request(pageRoutes(root), "editor-default")).json()).toEqual({ editor: null });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core Notes page editor routes reject invalid methods, pagination and preference bodies", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-editor-routes-"));
    try {
        const routes = pageRoutes(root);
        for (const query of ["offset=-1", "offset=1.5", "offset=9007199254740992", "limit=0", "limit=101", "limit=wat"]) {
            expect((await request(routes, `editors?${query}`)).status).toBe(400);
        }
        expect((await request(routes, "editors", { method: "POST" })).status).toBe(405);
        expect((await request(routes, "editor-default", { method: "PUT" })).status).toBe(405);
        for (const body of ["", "{", "[]", '{"extensionId":"../bad","pageId":"edit"}', " ".repeat(4097)]) {
            expect((await request(routes, "editor-default", { method: "POST", body })).status).toBe(400);
        }
        expect(await (await request(routes, "editor-default")).json()).toEqual({ editor: null });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

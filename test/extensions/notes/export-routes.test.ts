import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installImageRoutes } from "../../../extensions/notes/page-images.ts";
import { pageRefusal } from "../../../extensions/notes/page-refusal.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

const token = "a".repeat(64);

function setup(requestHost: (name: string, payload: any) => unknown) {
    const root = mkdtempSync(join(tmpdir(), "notes-export-route-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    const host = fakeNotesHost((name, payload) => requestHost(name, payload));
    try {
        installImageRoutes({ storage: { profile: root }, route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler), host } as never);
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
            const url = new URL(request.url);
            return routes.get(url.pathname.slice(1))?.(request, url) ?? new Response(null, { status: 404 });
        } });
        return { root, server, close: () => { server.stop(true); host.dispose(); rmSync(root, { recursive: true, force: true }); } };
    } catch (error) {
        host.dispose();
        rmSync(root, { recursive: true, force: true });
        throw error;
    }
}

test("HTTP read hides a chunk failure and closes its snapshot", async () => {
    let closed = 0;
    const fixture = setup((name, payload) => {
        if (name === "export-meta") return { title: "Crow", rev: 1, textSize: 100000, token };
        if (name === "export-chunk") {
            if (payload.offset === 0) return { data: Buffer.alloc(65536, 97).toString("base64"), next: 65536 };
            throw new Error("private /profile/notes.db");
        }
        if (name === "export-close") { closed++; return { ok: true }; }
        throw new Error("unexpected host request");
    });
    try {
        const response = await fetch(new URL("read", fixture.server.url), { method: "POST", body: JSON.stringify({ id: "crow" }) });
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: "Notes request failed." });
        expect(closed).toBe(1);
    } finally { fixture.close(); }
});

for (const invalid of [
    { name: "title", title: 1, rev: 1 },
    { name: "revision", title: "Crow", rev: 0 },
]) {
    test(`HTTP read refuses an invalid snapshot ${invalid.name} and closes its snapshot`, async () => {
        let closed = 0;
        let chunks = 0;
        const fixture = setup((name) => {
            if (name === "export-meta") return { title: invalid.title, rev: invalid.rev, textSize: 1, token };
            if (name === "export-chunk") { chunks++; return { data: "YQ==", next: null }; }
            if (name === "export-close") { closed++; return { ok: true }; }
            throw new Error("unexpected host request");
        });
        try {
            const response = await fetch(new URL("read", fixture.server.url), { method: "POST", body: JSON.stringify({ id: "crow" }) });
            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({ error: "Invalid note export information." });
            expect(chunks).toBe(0);
            expect(closed).toBe(1);
        } finally { fixture.close(); }
    });
}

test("routes hide host and filesystem errors and retain fixed validation", async () => {
    let failure: Error = new Error("secret /profile/notes.db");
    let filesystem = false;
    const fixture = setup((name) => {
        if (name === "image-lookup" && filesystem) return { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", mime: "image/png", size: 1 };
        if (failure instanceof NotesRefusal) return pageRefusal(failure);
        throw failure;
    });
    try {
        let response = await fetch(new URL("read", fixture.server.url), { method: "POST", body: JSON.stringify({ id: "crow" }) });
        expect(await response.text()).not.toContain("/profile");
        filesystem = true;
        response = await fetch(new URL("image?doc=crow&path=a.png", fixture.server.url));
        expect(await response.json()).toEqual({ error: "Notes request failed." });
        response = await fetch(new URL("image?doc=crow", fixture.server.url));
        expect(await response.json()).toEqual({ error: "Missing path." });
        filesystem = false;
        failure = new NotesRefusal("image not found", 404);
        response = await fetch(new URL("image?doc=crow&path=a.png", fixture.server.url));
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "Notes request failed." });
    } finally { fixture.close(); }
});

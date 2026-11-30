import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installImageRoutes } from "../../../extensions/notes/page-images.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";

const token = "a".repeat(64);

function setup(requestHost: (name: string, payload: any) => unknown) {
    const root = mkdtempSync(join(tmpdir(), "notes-export-route-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    installImageRoutes({ storage: { profile: root }, route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: unknown) => requestHost(name, payload) } } as never);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const url = new URL(request.url);
        return routes.get(url.pathname.slice(1))?.(request, url) ?? new Response(null, { status: 404 });
    } });
    return { root, server, close: () => { server.stop(true); rmSync(root, { recursive: true, force: true }); } };
}

test("HTTP export aborts on a midstream host failure and closes its snapshot", async () => {
    let closed = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fixture = setup(async (name, payload) => {
        if (name === "export-meta") return { name: "crow.md", title: "Crow", rev: 1, textSize: 100000, token };
        if (name === "export-chunk") {
            if (payload.offset === 0) return { data: Buffer.alloc(65536, 97).toString("base64"), next: 65536 };
            await gate;
            throw new Error("private /profile/notes.db");
        }
        if (name === "export-close") { closed++; return { ok: true }; }
        throw new Error("unexpected host request");
    });
    try {
        const response = await fetch(new URL("export?doc=crow", fixture.server.url));
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        expect((await reader.read()).value!.length).toBeGreaterThan(0);
        release();
        await expect((async () => { while (!(await reader.read()).done) {} })()).rejects.toThrow();
        for (let i = 0; i < 100 && closed === 0; i++) await Bun.sleep(5);
        expect(closed).toBeGreaterThan(0);
    } finally { fixture.close(); }
});

test("routes hide host and filesystem errors and retain fixed validation", async () => {
    let failure = "secret /profile/notes.db";
    const fixture = setup((name) => {
        if (name === "image-lookup" && failure === "filesystem") return { id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", mime: "image/png", size: 1 };
        throw new Error(failure);
    });
    try {
        for (const route of ["upload-start", "read"]) {
            const response = await fetch(new URL(route, fixture.server.url), { method: "POST", body: "{}" });
            expect(await response.text()).not.toContain("/profile");
        }
        let response = await fetch(new URL("export?doc=crow", fixture.server.url));
        expect(await response.json()).toEqual({ error: "Notes request failed." });
        failure = "filesystem";
        response = await fetch(new URL("image?doc=crow&path=a.png", fixture.server.url));
        expect(await response.json()).toEqual({ error: "Notes request failed." });
        response = await fetch(new URL("image?doc=crow", fixture.server.url));
        expect(await response.json()).toEqual({ error: "Missing path." });
        for (const [input, output] of [
            ["duplicate upload path", "duplicate upload path"],
            ["This note changed. Upload again.", "This note changed. Upload again."],
            ["image path contains a Markdown directory", "Image path contains a Markdown directory."],
            ["note exceeds the 1,000 image link limit", "The note exceeds the 1,000 image link limit."],
            ["file path exceeds the 1,024 byte limit", "File path exceeds the 1,024 byte limit."],
            ["note text exceeds 1 MiB or has an invalid size", "Note text exceeds 1 MiB or has an invalid size."],
            ["image exceeds 10 MiB or has an invalid size", "Image exceeds 10 MiB or has an invalid size."],
            ["upload exceeds the 200 image limit", "An upload can include at most 200 images."],
            ["upload images exceed the 128 MiB limit", "Upload images exceed the 128 MiB limit."],
            ["invalid image content", "The image content is invalid."],
        ] as const) {
            failure = input;
            response = await fetch(new URL("upload-start", fixture.server.url), { method: "POST", body: "{}" });
            expect(await response.json()).toEqual({ error: output });
        }
        failure = "duplicate upload path /profile/secret";
        response = await fetch(new URL("upload-start", fixture.server.url), { method: "POST", body: "{}" });
        expect(await response.json()).toEqual({ error: "Notes request failed." });
    } finally { fixture.close(); }
});

test("export rejects portable image collisions and releases the snapshot", async () => {
    let closed = 0;
    const fixture = setup((name) => {
        if (name === "export-meta") return { name: "crow.md", title: "Crow", rev: 1, textSize: 0, token };
        if (name === "export-links") return { items: [{ path: "CROW.md", id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", mime: "image/png", size: 1 }] };
        if (name === "export-close") { closed++; return { ok: true }; }
        throw new Error("unexpected request");
    });
    try {
        await expect((async () => {
            const response = await fetch(new URL("export?doc=crow", fixture.server.url));
            await response.arrayBuffer();
        })()).rejects.toThrow();
        for (let i = 0; i < 100 && closed === 0; i++) await Bun.sleep(5);
        expect(closed).toBeGreaterThan(0);
    } finally { fixture.close(); }
});

test("cancelling an export closes its snapshot", async () => {
    let closed = 0;
    const routes = new Map<string, VeraAnnexRouteHandler>();
    installImageRoutes({ storage: { profile: "/unused" }, route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string) => {
            if (name === "export-meta") return { name: "crow.md", title: "Crow", rev: 1, textSize: 1, token };
            if (name === "export-close") { closed++; return { ok: true }; }
            if (name === "export-chunk") return { data: "eA==", next: null };
            throw new Error("unexpected request");
        } } } as never);
    const request = new Request("http://localhost/export?doc=crow");
    const response = await routes.get("export")!(request, new URL(request.url));
    await response.body!.cancel();
    expect(closed).toBeGreaterThan(0);
});

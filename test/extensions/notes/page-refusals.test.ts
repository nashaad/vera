import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi, NotesApiError, NotesRequestError } from "../../../extensions/notes/browser/api.ts";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

test("@core Notes routes classify real store refusals across the page boundary", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-refusal-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    const signal = AbortSignal.timeout(30_000);
    const origin = { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } as const;
    activate({
        storage: { profile: root, machine: root },
        onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
    } as never);
    const stopPage = activatePage({
        storage: { profile: root, machine: root },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => {
            const result = await handlers.get(name)!(payload, { signal, origin });
            return JSON.parse(JSON.stringify(result)) as JsonValue;
        } },
    } as never);
    async function post(name: string, payload: unknown): Promise<Response> {
        const request = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
        return await routes.get(name)!(request, new URL(request.url));
    }
    async function check(name: string, payload: unknown, status: number, error: string): Promise<void> {
        const response = await post(name, payload);
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual({ error });
        expect(response.headers.get("cache-control")).toBe("no-store");
    }
    try {
        await check("head", { id: 42 }, 400, "invalid id");
        await check("read", { id: "absent" }, 404, "Notes request failed.");
        await check("rename", { id: "absent", title: "Lost" }, 404, "note not found");
        const created = await (await post("create", { title: "Map", text: "North" })).json() as { id: string };
        expect(await (await post("head", { id: created.id })).json()).toMatchObject({ rev: 1 });
        await check("revision", { id: created.id, rev: 3 }, 404, "invalid note revision");
        await check("save", { id: created.id, base_rev: 4, text: "South" }, 409, "invalid base revision");
        await check("create", { title: "Large", text: "x".repeat(1024 * 1024 + 1) }, 413,
            "note text exceeds the 1 MiB limit (1048576 bytes)");
        await check("upload-start", { name: "map.md", sourcePath: "map.md", textSize: 0, images: [], doc: created.id, baseRev: 9 }, 409,
            "This note changed. Upload again.");
        await check("upload-start", { name: "map.md", sourcePath: "map.md", textSize: 1024 * 1024 + 1, images: [] }, 413,
            "Note text exceeds 1 MiB or has an invalid size.");
        const upload = await (await post("upload-start", {
            name: "map.md", sourcePath: "map.md", textSize: 0, images: [{ path: "bad.png", name: "bad.png", size: 3 }],
        })).json() as { uploadId: string };
        const badImage = new Request(`http://localhost/upload-image?upload=${upload.uploadId}&path=bad.png`, {
            method: "POST", body: "bad",
        });
        const rejectedImage = await routes.get("upload-image")!(badImage, new URL(badImage.url));
        expect(rejectedImage.status).toBe(400);
        expect(await rejectedImage.json()).toEqual({ error: "The image content is invalid." });
        const missingImage = new Request(`http://localhost/image?doc=${created.id}&path=missing.png`);
        const image = await routes.get("image")!(missingImage, new URL(missingImage.url));
        expect(image.status).toBe(404);
        expect(await image.json()).toEqual({ error: "Notes request failed." });
        const missingExport = new Request("http://localhost/export?doc=absent");
        const exported = await routes.get("export")!(missingExport, new URL(missingExport.url));
        expect(exported.status).toBe(404);
        expect(await exported.json()).toEqual({ error: "Notes request failed." });
        const malformed = new Request("http://localhost/head", { method: "POST", body: "{" });
        const invalidJson = await routes.get("head")!(malformed, new URL(malformed.url));
        expect(invalidJson.status).toBe(400);
        expect((await invalidJson.json() as { error: string }).error).toBeTruthy();
        const malformedUpload = new Request("http://localhost/upload-start", { method: "POST", body: "{" });
        const invalidUpload = await routes.get("upload-start")!(malformedUpload, new URL(malformedUpload.url));
        expect(invalidUpload.status).toBe(400);
        expect(await invalidUpload.json()).toEqual({ error: "Notes request failed." });

        const brokenBody = new ReadableStream<Uint8Array>({
            start(controller) { controller.error(new Error("body stream failed")); },
        });
        const failedRequest = new Request("http://localhost/head", { method: "POST", body: brokenBody });
        const failedBody = await routes.get("head")!(failedRequest, new URL(failedRequest.url));
        expect(failedBody.status).toBe(500);
        expect(await failedBody.json()).toEqual({ error: "body stream failed" });

        const external = { signal, origin: { kind: "annex-page-server" } as const, caller: "acme.editor" };
        try {
            await handlers.get("rename")!({ id: "absent", title: "Lost" }, external);
            throw new Error("expected missing note");
        } catch (error) {
            expect(error).toBeInstanceOf(NotesRefusal);
            expect((error as Error).message).toBe("note not found");
        }
        const originalFetch = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
            const url = new URL(request.url);
            return await routes.get(url.pathname.slice(1))!(request, url);
        }) as typeof fetch;
        try {
            const api = new NotesApi("http://localhost/");
            await expect(api.rename("absent", "Lost")).rejects.toBeInstanceOf(NotesApiError);
            await expect(api.save(created.id, 4, "South")).rejects.toBeInstanceOf(NotesApiError);
            await expect(api.save(created.id, 1, "x".repeat(1024 * 1024 + 1))).rejects.toBeInstanceOf(NotesRequestError);
        } finally {
            globalThis.fetch = originalFetch;
        }

        const database = new Database(join(root, "notes.db"));
        try {
            database.exec("ALTER TABLE documents RENAME TO documents_unavailable");
            const response = await post("head", { id: created.id });
            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({ error: "no such table: documents" });
        } finally {
            database.exec("ALTER TABLE documents_unavailable RENAME TO documents");
            database.close();
        }
    } finally {
        await stopPage();
        await dispose?.();
        rmSync(root, { recursive: true, force: true });
    }
});

test("Notes routes hide internal failures and refuse invalid export information", async () => {
    const routes = new Map<string, VeraAnnexRouteHandler>();
    const stopPage = activatePage({
        storage: { profile: "/unused", machine: "/unused" },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: fakeNotesHost((name) => {
            if (name === "image-upload-start") throw new SyntaxError("internal failure");
            if (name === "export-meta") return { ready: false };
            throw new Error("unexpected request");
        }),
    } as never);
    try {
        const upload = new Request("http://localhost/upload-start", { method: "POST", body: "{}" });
        const failed = await routes.get("upload-start")!(upload, new URL(upload.url));
        expect(failed.status).toBe(500);
        expect(await failed.json()).toEqual({ error: "Notes request failed." });
        expect(failed.headers.get("cache-control")).toBe("no-store");
        const invalidExport = new Request("http://localhost/export?doc=crow&check=1");
        const response = await routes.get("export")!(invalidExport, new URL(invalidExport.url));
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: "Invalid note export information." });
    } finally {
        await stopPage();
    }
});

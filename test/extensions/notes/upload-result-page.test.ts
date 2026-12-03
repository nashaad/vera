import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installImageRoutes } from "../../../extensions/notes/page-images.ts";
import { pageRefusal } from "../../../extensions/notes/page-refusal.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";
import { UPLOAD_OPEN_CONFLICTS_ERROR } from "../../../extensions/notes/upload-errors.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

test("upload finish reassembles a large host result", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-result-page-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    const payload = { note: { id: "note" }, result: { text: "x".repeat(1_000_001) } };
    const data = Buffer.from(JSON.stringify(payload));
    const token = "a".repeat(64);
    installImageRoutes({
        storage: { profile: root },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: fakeNotesHost(async (name, input: { offset: number }) => {
            if (name === "image-upload-start") return { uploadId: "upload" };
            if (name === "image-upload-finish") return { resultToken: token, resultBytes: data.length };
            if (name !== "image-upload-result") throw new Error("unexpected request");
            const end = Math.min(input.offset + 65536, data.length);
            return { data: data.subarray(input.offset, end).toString("base64"), next: end === data.length ? null : end };
        }),
    } as never);
    const call = async (name: string, value: unknown) => {
        const url = new URL(`http://localhost/${name}`);
        return await routes.get(name)!(new Request(url.toString(), { method: "POST", body: JSON.stringify(value) }), url);
    };
    try {
        const start = await call("upload-start", { name: "crow.md", sourcePath: "crow.md", textSize: 0, images: [] });
        const { uploadId } = await start.json() as { uploadId: string };
        const response = await call("upload-finish", { uploadId, text: "" });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(payload);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("upload routes preserve the open-conflict refusal", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-upload-refusal-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    installImageRoutes({
        storage: { profile: root },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: fakeNotesHost(async (name) => {
            if (name === "image-upload-abort") return {};
            return pageRefusal(new NotesRefusal(UPLOAD_OPEN_CONFLICTS_ERROR, 409));
        }),
    } as never);
    try {
        for (const [name, body] of [
            ["upload-start", { name: "crow.md", sourcePath: "crow.md", textSize: 0, images: [] }],
            ["upload-finish", { uploadId: "upload", text: "" }],
        ] as const) {
            const url = new URL(`http://localhost/${name}`);
            const response = await routes.get(name)!(new Request(url.toString(), { method: "POST", body: JSON.stringify(body) }), url);
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual({ error: "Resolve open conflicts before uploading into this note." });
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

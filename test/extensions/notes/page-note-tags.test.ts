import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { fakeNotesHost, useFakeNotesProcess } from "./notes-process-fake.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

test("the page library route tags, lists and untags a note and refuses a deleted one", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-tags-page-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let stopRuntime: (() => void) | undefined;
    let stopHost: (() => void) | undefined;
    let restoreProcess: (() => void) | undefined;
    let dispose: (() => void | Promise<void>) | undefined;
    let disposePage: (() => Promise<void>) | undefined;
    try {
        const runtime = openNotes(root);
        stopRuntime = () => runtime.dispose();
        const host = fakeNotesHost((name, payload, _signal, context) => runtime.handle(name as Parameters<typeof runtime.handle>[0], payload, context));
        stopHost = () => host.dispose();
        restoreProcess = useFakeNotesProcess(host);
        activate({
            storage: { profile: root, machine: root },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} },
        } as never);
        disposePage = activatePage({
            storage: { profile: root, machine: root },
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: { request: async (name: string, payload: JsonValue, signal: AbortSignal) => handlers.get(name)!(payload, {
                signal, origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
            }) },
        } as never);
        async function post(name: string, payload: JsonValue): Promise<Response> {
            const request = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
            return routes.get(name)!(request, new URL(request.url));
        }
        const created = await (await post("create", { title: "Chart", text: "one" })).json() as { id: string };
        const id = created.id;
        expect((await post("library", { action: "tag", id, tag: " survey " })).status).toBe(200);
        expect(await (await post("library", { action: "noteTags", id })).json()).toEqual(["survey"]);
        expect(await (await post("library", { action: "untag", id, tag: "SURVEY" })).json()).toEqual({});
        expect(await (await post("library", { action: "noteTags", id })).json()).toEqual([]);

        const refused = await post("library", { action: "tag", id, tag: "x".repeat(121) });
        expect(refused.status).toBe(400);
        expect(await refused.json()).toEqual({ error: "Invalid tag" });

        await post("library", { action: "tag", id, tag: "kept" });
        await post("delete", { id });
        const gone = await post("library", { action: "tag", id, tag: "after" });
        expect(gone.status).toBe(400);
        expect(await gone.json()).toEqual({ error: "Note unavailable" });
    } finally {
        await dispose?.();
        restoreProcess?.();
        stopHost?.();
        stopRuntime?.();
        await disposePage?.();
        rmSync(root, { recursive: true, force: true });
    }
});

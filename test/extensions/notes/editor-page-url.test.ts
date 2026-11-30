import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { resolvePageRequest } from "../../../clients/ui/src/pagepane/resolve-request.ts";
import { mount as mountNotes } from "../../../extensions/notes/browser/main.ts";
import { newNoteId } from "../../../extensions/notes/ids.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { loadExtensionManifest } from "../../../src/extensions/manifest.ts";
import { mount as mountEditor } from "../../fixtures/notes/editor/page.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

type EditorRouteHandler = (request: Request, url: URL) => Response | Promise<Response>;

interface FixtureEditorHost {
    call(extension: string, name: string, body: unknown): Promise<unknown>;
}

interface FixtureEditorPage {
    route(name: string, handler: EditorRouteHandler): void;
    host: FixtureEditorHost;
}

interface FixtureEditorServer {
    activatePage(page: FixtureEditorPage): void;
}

const { JSDOM } = createRequire(new URL("../../../packages/notes/package.json", import.meta.url))("jsdom") as {
    JSDOM: new (html: string, options: { url: string }) => { window: Window & typeof globalThis };
};

async function waitFor(check: () => boolean): Promise<void> {
    for (let index = 0; index < 100; index++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

function click(root: HTMLElement, label: string): void {
    const button = Array.from(root.querySelectorAll("button")).find(item => item.textContent === label || item.querySelector(".notes-row-title")?.textContent === label);
    if (!button) throw new Error(`Missing button ${label}`);
    button.click();
}

test("Notes Open with passes the note URL to an editor that refuses invalid IDs", async () => {
    const restore = installDOM();
    const originalWindow = globalThis.Window;
    const originalFetch = globalThis.fetch;
    globalThis.Window = window.Window;
    const id = newNoteId(Date.now());
    const { manifest } = loadExtensionManifest(fileURLToPath(new URL("../../fixtures/notes/editor", import.meta.url)));
    const contribution = manifest.contributes.pages[0]!;
    expect(contribution.editor_for).toBe("vera.notes");
    expect(manifest.capabilities).toContain("requests.call");
    const page = { extensionId: manifest.id, pageId: contribution.id, label: contribution.label, path: `/x/${manifest.id}/${contribution.id}` };
    const calls: { name: string; body: unknown }[] = [];
    let openedPath: string | undefined;
    const routes = new Map<string, EditorRouteHandler>();
    const serverPath = "../../fixtures/notes/editor/server.ts";
    const { activatePage } = await import(serverPath) as FixtureEditorServer;
    activatePage({
        route: (name: string, handler: EditorRouteHandler) => routes.set(name, handler),
        host: { call: async (extension: string, name: string, body: unknown) => {
            expect(extension).toBe("vera.notes");
            calls.push({ name, body });
            if (name === "read") return { text: "crow", rev: 1 };
            if (name === "save") return { rev: 2 };
            throw new Error(`Unexpected editor request ${name}`);
        } },
    });
    const desktop = new FakeDesktop();
    Object.assign(desktop, {
        openPage: async (target: { extensionId: string; pageId: string; query: unknown }) => {
            openedPath = resolvePageRequest([page], target.extensionId, target.pageId, target.query)?.path;
            return openedPath !== undefined;
        },
    });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        const name = url.pathname.split("/").at(-1)!;
        if (url.pathname.startsWith("/editor/")) {
            const handler = routes.get(name);
            if (!handler) throw new Error(`Unexpected editor route ${name}`);
            return handler(new Request(url, init), url);
        }
        if (name === "list") return Response.json({ notes: [{ id, title: "Chart", updatedAt: 1 }], next_cursor: null });
        if (name === "read") return Response.json({ rev: 1, title: "Chart", text: "crow" });
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [{ extensionId: page.extensionId, pageId: page.pageId, title: page.label }], nextOffset: null });
        if (name === "editor-default") return Response.json({ editor: null });
        throw new Error(`Unexpected route ${url}`);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mountNotes(root, { api: "http://localhost/notes/", desktop });
    const documents: InstanceType<typeof JSDOM>[] = [];
    try {
        await waitFor(() => root.textContent?.includes("Chart") === true);
        click(root, "Chart");
        await waitFor(() => root.querySelector(".cm-editor") !== null && !root.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled);
        click(root, "Open with");
        click(root, contribution.label);
        await waitFor(() => openedPath !== undefined);
        expect(openedPath).toBe(`${page.path}?note=${id}`);

        const openEditor = async (path: string): Promise<HTMLElement> => {
            const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: new URL(path, "http://localhost/").href });
            documents.push(dom);
            const editorRoot = dom.window.document.querySelector<HTMLElement>("#root")!;
            mountEditor(editorRoot, { api: "http://localhost/editor/" });
            return editorRoot;
        };
        const editor = await openEditor(openedPath!);
        await waitFor(() => editor.textContent === "SaveReady");
        expect(calls).toEqual([{ name: "read", body: { id } }]);
        expect(editor.querySelector("textarea")?.value).toBe("crow");
        editor.querySelector("textarea")!.value = "crow sails";
        editor.querySelector("button")!.click();
        await waitFor(() => editor.textContent === "SaveSaved");
        expect(calls[1]).toEqual({ name: "save", body: { id, base_rev: 1, text: "crow sails" } });

        for (const query of ["", "?note=note_1", "?note=note_80000000000000000000000000", "?note=note_0000000000000000000000000I", "?note=..%2F..%2Fsecret", "?note=%252e%252e%252fsecret"]) {
            const before = calls.length;
            const rejected = await openEditor(`${page.path}${query}`);
            expect(rejected.textContent).toBe("Invalid note ID");
            expect(rejected.querySelector("button")).toBeNull();
            expect(calls).toHaveLength(before);
        }
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        for (const dom of documents) dom.window.close();
        globalThis.fetch = originalFetch;
        globalThis.Window = originalWindow;
        restore();
    }
});

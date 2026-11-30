import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mount as mountSource, CONFLICT_NOTICE } from "../../../extensions/notes-source/browser/main.ts";
import { mount as mountNotes } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

interface TestRegistry {
    callAnnexRequest(caller: string, target: string, name: string, payload: JsonValue, signal: AbortSignal): Promise<JsonValue>;
    handlePageRequest(extension: string, page: string, name: string, payload: JsonValue, signal: AbortSignal): Promise<JsonValue>;
    close(): Promise<void>;
}

interface RegistryModule {
    startExtensionRegistry(options: {
        extensions: { path: string; enabled: boolean; config: object }[];
        storageRoots: { profile: string; machine: string };
        requestCallsAvailable: boolean;
    }): Promise<TestRegistry>;
}

type RouteHandler = (request: Request, url: URL) => Response | Promise<Response>;

interface TestPage {
    route(name: string, handler: RouteHandler): void;
    storage?: { profile: string; machine: string };
    editors?: { list(): { pages: readonly never[]; nextOffset: null } };
    host: {
        call?: (extension: string, name: string, payload?: JsonValue) => Promise<JsonValue>;
        request?: (name: string, payload: JsonValue, signal: AbortSignal) => Promise<JsonValue>;
    };
}

interface PageModule {
    activatePage(page: TestPage): void;
}

async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200; i++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for page state");
}

async function checkSourceIntegration(scenario: "person" | "source" | "metadata"): Promise<void> {
    // Host routes use Bun stream types that conflict with the browser test's DOM types.
    const registryPath = "../../../src/extensions/registry.ts";
    const sourcePagePath = "../../../extensions/notes-source/page-server.ts";
    const notesPagePath = "../../../extensions/notes/page-server.ts";
    const { startExtensionRegistry } = await import(registryPath) as RegistryModule;
    const { activatePage: activateSourcePage } = await import(sourcePagePath) as PageModule;
    const { activatePage: activateNotesPage } = await import(notesPagePath) as PageModule;
    const root = mkdtempSync(join(tmpdir(), "notes-source-conflict-"));
    const extensions = ["notes", "notes-source"].map(name => ({
        path: fileURLToPath(new URL(`../../../extensions/${name}`, import.meta.url)),
        enabled: true,
        config: {},
    }));
    const registry = await startExtensionRegistry({
        extensions,
        storageRoots: { profile: root, machine: join(root, "machine") },
        requestCallsAvailable: true,
    });
    const restoreDOM = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    const signal = AbortSignal.timeout(10000);
    const sourceRoutes = new Map<string, RouteHandler>();
    const notesRoutes = new Map<string, RouteHandler>();
    let closeSource: (() => void) | undefined;
    let closeNotes: (() => void) | undefined;
    try {
        activateSourcePage({
            route: (name: string, handler: RouteHandler) => { sourceRoutes.set(name, handler); },
            host: { call: (extension: string, name: string, payload?: JsonValue) =>
                registry.callAnnexRequest("vera.notes-source", extension, name, payload ?? null, signal) },
        });
        activateNotesPage({
            storage: { profile: root, machine: join(root, "machine") },
            editors: { list: () => ({ pages: [], nextOffset: null }) },
            route: (name: string, handler: RouteHandler) => { notesRoutes.set(name, handler); },
            host: { request: (name: string, payload: JsonValue, requestSignal: AbortSignal) =>
                registry.handlePageRequest("vera.notes", "notes", name, payload, requestSignal) },
        });
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const request = input instanceof Request ? new Request(input, init) : new Request(new URL(String(input), "http://localhost"), init);
            const url = new URL(request.url);
            const [, page, name] = url.pathname.split("/");
            const handler = (page === "source" ? sourceRoutes : page === "notes" ? notesRoutes : undefined)?.get(name!);
            if (!handler) throw new Error(`Unknown route ${url.pathname}`);
            return handler(request, url);
        }) as typeof fetch;
        const direct = (name: string, payload: JsonValue) => registry.handlePageRequest("vera.notes", "notes", name, payload, signal);
        if (scenario === "metadata") {
            const linking = await direct("create", { title: "Links", text: "[[Target#^old]] [[Target#^gone]]" }) as { id: string };
            const uploadedText = '---\ncustom: yes\nvera-block-aliases: ["old = kept"]\nvera-deleted-blocks: ["gone rev 12"]\n---\nBody ^kept\n';
            const manifest = { name: "Target.md", sourcePath: "Target.md", textSize: Buffer.byteLength(uploadedText), images: [] };
            const started = await direct("image-upload-start", { manifest }) as { uploadId: string };
            const uploaded = await direct("image-upload-finish", { uploadId: started.uploadId, text: uploadedText }) as { note: { id: string }; warnings?: string[] };
            expect(uploaded.warnings).toBeUndefined();
            const id = uploaded.note.id;
            window.history.replaceState(null, "", `?note=${id}`);
            const sourceRoot = document.createElement("div");
            document.body.append(sourceRoot);
            closeSource = mountSource(sourceRoot, { api: "http://localhost/source/" });
            await waitFor(() => sourceRoot.querySelector(".cm-editor") !== null);
            const editor = EditorView.findFromDOM(sourceRoot.querySelector(".cm-editor")!)!;
            const storedText = "---\ncustom: yes\n---\nBody ^kept\n";
            expect(editor.state.doc.toString()).toBe(storedText);
            const body = storedText.indexOf("Body");
            editor.dispatch({ changes: { from: body, to: body + 4, insert: "Changed" }, userEvent: "input.type" });
            sourceRoot.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
            await waitFor(() => sourceRoot.textContent!.includes("Saved"));
            expect(await direct("read", { id })).toMatchObject({ rev: 2, text: storedText.replace("Body", "Changed") });
            expect(await direct("resolve-link", { target: "Target#^old" })).toMatchObject({ status: "resolved", id, block_id: "kept" });
            expect(await direct("resolve-link", { target: "Target#^gone" })).toMatchObject({ status: "deleted", id, rev: null });
            const exported = async (doc: string): Promise<string> => {
                const meta = await direct("export-meta", { doc, frontmatter: true }) as { token: string; rev: number };
                try {
                    const chunk = await direct("export-chunk", { doc, token: meta.token, rev: meta.rev, offset: 0 }) as { data: string; next: number | null };
                    expect(chunk.next).toBeNull();
                    return Buffer.from(chunk.data, "base64").toString("utf8");
                } finally {
                    await direct("export-close", { token: meta.token });
                }
            };
            expect(await exported(id)).toBe(uploadedText.replace("gone rev 12", "gone").replace("Body", "Changed"));
            expect(await exported(linking.id)).toBe("[[Target#^kept]] [[Target#^gone]]");
            return;
        }
        const created = await direct("create", { title: "Crow chart", text: "Original\n" }) as { id: string };
        window.history.replaceState(null, "", `?note=${created.id}`);
        const sourceRoot = document.createElement("div");
        document.body.append(sourceRoot);
        closeSource = mountSource(sourceRoot, { api: "http://localhost/source/" });
        await waitFor(() => sourceRoot.querySelector(".cm-editor") !== null);
        const sourceEditor = EditorView.findFromDOM(sourceRoot.querySelector(".cm-editor")!)!;
        expect(sourceEditor.state.doc.toString()).toBe("Original\n");
        if (scenario === "person") {
            await direct("save", { id: created.id, base_rev: 1, text: "Theirs\n" });
        } else {
            const response = await fetch("http://localhost/source/save", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ id: created.id, base_rev: 1, text: "Theirs\n" }),
            });
            expect(response.status).toBe(200);
        }
        sourceEditor.dispatch({ changes: { from: 0, to: 8, insert: "Mine" } });
        sourceRoot.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
        await waitFor(() => sourceRoot.textContent!.includes(CONFLICT_NOTICE));
        expect(sourceEditor.state.doc.toString()).toBe("Theirs\n");
        closeSource();
        closeSource = undefined;
        sourceRoot.remove();

        const notesRoot = document.createElement("div");
        document.body.append(notesRoot);
        closeNotes = mountNotes(notesRoot, { api: "http://localhost/notes/", desktop: new FakeDesktop() });
        await waitFor(() => notesRoot.querySelector(".notes-row") !== null);
        (notesRoot.querySelector(".notes-row") as HTMLButtonElement).click();
        await waitFor(() => notesRoot.querySelector(".notes-conflict-box") !== null);
        const box = notesRoot.querySelector(".notes-conflict-box")!;
        const keptAuthor = scenario === "person" ? "person" : "editor:vera.notes-source";
        expect(box.querySelector(".notes-conflict-header")?.textContent).toBe(`Conflict with ${keptAuthor}`);
        expect(box.textContent).toContain("Mine");
        expect(EditorView.findFromDOM(notesRoot.querySelector(".cm-editor")!)!.state.doc.toString()).toBe("Theirs\n");
        const conflicts = await direct("conflicts", { id: created.id, state: "open" }) as { conflicts: unknown[] };
        expect(conflicts.conflicts).toEqual([expect.objectContaining({
            author: "editor:vera.notes-source", keptAuthor, kept: "Theirs", mine: "Mine",
        })]);
    } finally {
        closeSource?.();
        closeNotes?.();
        await new Promise(resolve => setTimeout(resolve, 20));
        globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restoreDOM();
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
}

test("@core a source conflict against a person survives reopening in the Vera editor", async () => {
    await checkSourceIntegration("person");
});

test("@core a source conflict against another source save shows its author", async () => {
    await checkSourceIntegration("source");
});

test("source editing preserves uploaded paragraph-link metadata for export", async () => {
    await checkSourceIntegration("metadata");
});

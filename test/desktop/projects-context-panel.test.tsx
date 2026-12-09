import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { clearFileOpenForTest, subscribeFileOpen } from "../../clients/ui/src/session/fileOpen.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type {
    ProjectFileEntry,
    ProjectFileRoot,
    ProjectFilesPage,
    ProjectRequestName,
    ProjectsResult,
    ProjectSummary,
} from "../../clients/ui/src/protocol/projects.ts";
import type { ArtifactListing } from "../../clients/ui/src/protocol/palette-sources.ts";
import { ContextPanel } from "../../clients/ui/src/projects/ContextPanel.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

interface FakeHost {
    readonly folders?: readonly string[];
    readonly roots?: readonly ProjectFileRoot[];
    readonly description?: string;
    readonly listFiles?: (payload: Record<string, unknown>) => Promise<ProjectsResult<ProjectFilesPage>>;
    readonly addFolder?: (folder: string) => Promise<ProjectsResult<{ folders: readonly string[]; updated_at: number }>>;
    readonly removeFolder?: (folder: string) => Promise<ProjectsResult<{ folders: readonly string[]; updated_at: number }>>;
    readonly chosenFolder?: string | undefined;
    readonly artifacts?: readonly ArtifactListing[];
}

interface Calls {
    readonly projects: { readonly name: ProjectRequestName; readonly payload: Record<string, unknown> }[];
    readonly chosen: number;
    readonly revealed: string[];
}

async function flush(ms = 0): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

async function waitFor(check: () => boolean, ms = 2_000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > ms) throw new Error("Timed out waiting for condition.");
        await flush(10);
    }
}

function project(id: string, folders: readonly string[] = []): ProjectSummary {
    return {
        id,
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 1,
        coordinator_count: 1,
        sessions: [{ id: "coord", role: "coordinator" }],
    };
}

function record(id: string, folders: readonly string[]): Record<string, unknown> {
    return {
        schema_version: 1,
        id,
        title: "Crow chart",
        ask: "Plot the route",
        folders,
        created_at: 1,
        updated_at: 2,
        sessions: [{ id: "coord", role: "coordinator", values: {} }],
        values: {},
    };
}

function workbench(): WorkbenchApi {
    return {
        layout: { containers: [{ id: "files", location: "rightPane", hidden: false }] },
        dispatch: () => {},
        run: async () => {},
        hidden: new Set(),
        openMenu: () => {},
    } as unknown as WorkbenchApi;
}

async function mount(
    host: FakeHost,
    id: string,
): Promise<{ readonly container: HTMLElement; readonly calls: Calls; readonly close: () => Promise<void> }> {
    const window = new Window({ url: "https://example.test" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        HTMLButtonElement: window.HTMLButtonElement,
        Node: window.Node,
        Event: window.Event,
        MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const calls: Calls = { projects: [], chosen: 0, revealed: [] };
    const bridge = {
        projects: async (name: ProjectRequestName, payload: Record<string, unknown>) => {
            calls.projects.push({ name, payload });
            switch (name) {
                case "get":
                    return { ok: true, value: record(id, host.folders ?? []) };
                case "get-description":
                    return {
                        ok: true,
                        value: { text: host.description ?? "", version: "v1", updated_at: 1 },
                    };
                case "list-roots":
                    return { ok: true, value: { roots: host.roots ?? [] } };
                case "list-files":
                    return host.listFiles === undefined
                        ? {
                            ok: true,
                            value: {
                                folder: (payload.folder as string | undefined) ?? "/Users/nash/Projects/crow/files",
                                root: (payload.folder as string | undefined) ?? "/Users/nash/Projects/crow/files",
                                files: [], total: 0, next_cursor: null, truncated: false,
                            },
                        }
                        : host.listFiles(payload);
                case "add-folder":
                    return host.addFolder === undefined
                        ? { ok: false, reason: "add-folder not faked" }
                        : host.addFolder(payload.folder as string);
                case "remove-folder":
                    return host.removeFolder === undefined
                        ? { ok: false, reason: "remove-folder not faked" }
                        : host.removeFolder(payload.folder as string);
                default:
                    return { ok: false, reason: `unexpected request ${name}` };
            }
        },
        chooseFolder: async () => {
            calls.chosen += 1;
            return host.chosenFolder;
        },
        revealFolder: async (path: string) => {
            calls.revealed.push(path);
            return true;
        },
        listArtifacts: async () => ({ ok: true, artifacts: host.artifacts ?? [] }),
    } as unknown as DesktopBridge;
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: bridge });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const api = workbench();
    await act(async () => {
        root.render(
            <WorkbenchContext.Provider value={api}>
                <ContextPanel project={project(id)} coordinatorId="coord" />
            </WorkbenchContext.Provider>,
        );
    });
    return {
        container: container as unknown as HTMLElement,
        calls,
        close: async () => {
            await act(async () => { root.unmount(); });
            await window.happyDOM.close();
            clearFileOpenForTest();
            for (const [key, descriptor] of previous) {
                if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
                else Object.defineProperty(globalThis, key, descriptor);
            }
        },
    };
}

afterEach(() => {
    clearFileOpenForTest();
});

test("@core context folder section lists paths, reveals them and confirms removal", async () => {
    const folder = "/Users/nash/Projects/crow";
    const mounted = await mount({
        folders: [folder],
        removeFolder: async () => ({ ok: true, value: { folders: [], updated_at: 5 } }),
    }, "project-folders");
    try {
        await waitFor(() => mounted.container.querySelector(".project-folder-path") !== null);
        const path = mounted.container.querySelector<HTMLButtonElement>(".project-folder-path")!;
        expect(path.textContent).toBe("~/Projects/crow");
        expect(path.title).toBe(folder);
        await act(async () => { path.click(); });
        expect(mounted.calls.revealed).toEqual([folder]);

        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-folder-remove")!.click();
        });
        const dialog = mounted.container.querySelector('[role="alertdialog"]');
        expect(dialog?.textContent).toContain("is revoked now");
        expect(dialog?.textContent).toContain("are not stopped");
        expect(dialog?.textContent).toContain("need approval");
        await act(async () => {
            [...mounted.container.querySelectorAll<HTMLButtonElement>(".project-folder-confirm-actions button")]
                .find((button) => button.textContent === "Cancel")!.click();
        });
        expect(mounted.container.querySelector('[role="alertdialog"]')).toBeNull();
        expect(mounted.calls.projects.some((call) => call.name === "remove-folder")).toBe(false);

        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-folder-remove")!.click();
        });
        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-folder-confirm-remove")!.click();
        });
        await waitFor(() => mounted.container.textContent?.includes("This project works in its own files folder.") ?? false);
        const removed = mounted.calls.projects.filter((call) => call.name === "remove-folder");
        expect(removed).toHaveLength(1);
        expect(removed[0]!.payload).toEqual({ project_id: "project-folders", folder });
    } finally {
        await mounted.close();
    }
});

test("@core context folder section adds a folder and shows add errors inline", async () => {
    const added = "/Users/nash/Projects/raven";
    let fail = false;
    const mounted = await mount({
        folders: [],
        chosenFolder: added,
        addFolder: async () => fail
            ? { ok: false, reason: "folder does not exist: /Users/nash/Projects/raven" }
            : { ok: true, value: { folders: [added], updated_at: 5 } },
    }, "project-add-folder");
    try {
        await waitFor(() => mounted.container.textContent?.includes("This project works in its own files folder.") ?? false);
        await act(async () => {
            [...mounted.container.querySelectorAll<HTMLButtonElement>("button")]
                .find((button) => button.textContent === "Add folder")!.click();
        });
        await waitFor(() => mounted.container.querySelector(".project-folder-path") !== null);
        expect(mounted.container.querySelector(".project-folder-path")?.textContent).toBe("~/Projects/raven");
        expect(mounted.calls.chosen).toBe(1);

        fail = true;
        await act(async () => {
            [...mounted.container.querySelectorAll<HTMLButtonElement>("button")]
                .find((button) => button.textContent === "Add folder")!.click();
        });
        await waitFor(() => mounted.container.querySelector(".context-error") !== null);
        expect(mounted.container.querySelector(".context-error")?.textContent)
            .toBe("folder does not exist: /Users/nash/Projects/raven");
    } finally {
        await mounted.close();
    }
});

test("@core context lists each project folder as a root and walks one level at a time", async () => {
    const web = "/Users/nash/Projects/crow/web";
    const files = "/Users/nash/Projects/crow/files";
    const entry = (name: string, kind: "file" | "folder", modified_at: number): ProjectFileEntry =>
        ({ name, kind, size: 1, modified_at });
    const pages: Record<string, ProjectFilesPage> = {
        [web]: {
            folder: web, root: web,
            files: [entry("src", "folder", 3_000), entry("plan.md", "file", 2_000)],
            total: 2, next_cursor: null, truncated: false,
        },
        [`${web}/src`]: {
            folder: `${web}/src`, root: web,
            files: [entry("main.ts", "file", 1_000)],
            total: 1, next_cursor: null, truncated: false,
        },
        [files]: {
            folder: files, root: files,
            files: [entry("notes.md", "file", 500)],
            total: 1, next_cursor: null, truncated: false,
        },
    };
    const mounted = await mount({
        roots: [{ name: "web", path: web, kind: "folder" }, { name: "files", path: files, kind: "files" }],
        listFiles: async (payload) => ({ ok: true, value: pages[payload.folder as string]! }),
    }, "project-roots");
    const titles = (): string[] => [...mounted.container.querySelectorAll(".project-file-title")]
        .map((element) => element.textContent ?? "");
    const row = (name: string): HTMLButtonElement =>
        [...mounted.container.querySelectorAll<HTMLButtonElement>(".project-file-row")]
            .find((button) => button.querySelector(".project-file-title")?.textContent === name)!;
    try {
        await waitFor(() => mounted.container.querySelectorAll(".project-file-row").length === 2);
        expect(titles()).toEqual(["files", "web"]);
        expect(row("web").title).toBe(web);

        await act(async () => { row("web").click(); });
        await waitFor(() => titles().includes("src"));
        expect(titles()).toEqual(["src", "plan.md"]);

        await act(async () => { row("src").click(); });
        await waitFor(() => titles().includes("main.ts"));
        expect(titles()).toEqual(["main.ts"]);
        expect(mounted.container.querySelector(".project-files-breadcrumb")?.textContent).toContain("web / src");

        const back = (): HTMLButtonElement => mounted.container.querySelector<HTMLButtonElement>(".project-files-back")!;
        await act(async () => { back().click(); });
        await waitFor(() => titles().includes("plan.md"));
        expect(titles()).toEqual(["src", "plan.md"]);
        await act(async () => { back().click(); });
        await waitFor(() => mounted.container.querySelectorAll(".project-file-row").length === 2);
        expect(titles()).toEqual(["files", "web"]);
    } finally {
        await mounted.close();
    }
});

test("@core context files page through one root without keeping earlier pages", async () => {
    const web = "/Users/nash/Projects/crow/web";
    const firstPage: ProjectFilesPage = {
        folder: web, root: web,
        files: [
            { name: "plan.md", kind: "file", size: 10, modified_at: 3_000 },
            { name: "notes", kind: "folder", size: 0, modified_at: 2_000 },
        ],
        total: 3,
        next_cursor: { modified_at: 2_000, name: "notes" },
        truncated: false,
    };
    const secondPage: ProjectFilesPage = {
        folder: web, root: web,
        files: [{ name: "old.md", kind: "file", size: 4, modified_at: 1_000 }],
        total: 3,
        next_cursor: null,
        truncated: false,
    };
    const mounted = await mount({
        roots: [{ name: "web", path: web, kind: "folder" }],
        listFiles: async (payload) => ({
            ok: true,
            value: payload.cursor === undefined ? firstPage : secondPage,
        }),
    }, "project-files");
    const titles = (): string[] => [...mounted.container.querySelectorAll(".project-file-title")]
        .map((element) => element.textContent ?? "");
    try {
        await waitFor(() => mounted.container.querySelector(".project-file-row") !== null);
        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-file-row")!.click();
        });
        await waitFor(() => mounted.container.querySelectorAll(".project-file-row").length === 2);
        expect(titles()).toEqual(["plan.md", "notes"]);

        const pageButton = (label: string): HTMLButtonElement =>
            [...mounted.container.querySelectorAll<HTMLButtonElement>(".project-files-page")]
                .find((button) => button.textContent === label)!;
        await act(async () => { pageButton("Next page").click(); });
        await waitFor(() => mounted.container.querySelectorAll(".project-file-row").length === 1);
        expect(titles()).toEqual(["old.md"]);
        const pages = mounted.calls.projects.filter((call) => call.name === "list-files");
        expect(pages).toHaveLength(2);
        expect(pages[1]!.payload.cursor).toEqual({ modified_at: 2_000, name: "notes" });
        expect(pages[1]!.payload.folder).toBe(web);

        await act(async () => { pageButton("Previous page").click(); });
        await waitFor(() => mounted.container.querySelectorAll(".project-file-row").length === 2);
        expect(titles()).toEqual(["plan.md", "notes"]);
        const reread = mounted.calls.projects.filter((call) => call.name === "list-files");
        expect(reread).toHaveLength(3);
        expect(reread[2]!.payload).not.toHaveProperty("cursor");
    } finally {
        await mounted.close();
    }
});

test("@core context project files open in the Files pane and folders navigate deeper", async () => {
    const opened: string[] = [];
    const unsubscribe = subscribeFileOpen("coord", (path) => opened.push(path));
    const web = "/Users/nash/Projects/crow/web";
    const entry = (name: string, kind: "file" | "folder"): ProjectFileEntry =>
        ({ name, kind, size: 1, modified_at: 1_000 });
    const mounted = await mount({
        roots: [{ name: "web", path: web, kind: "folder" }],
        listFiles: async (payload) => ({
            ok: true,
            value: payload.folder === web
                ? {
                    folder: web, root: web,
                    files: [entry("plan.md", "file"), entry("notes", "folder")],
                    total: 2, next_cursor: null, truncated: false,
                }
                : {
                    folder: `${web}/notes`, root: web,
                    files: [{ name: "todo.md", kind: "file", size: 1, modified_at: 900 }],
                    total: 1, next_cursor: null, truncated: false,
                },
        }),
    }, "project-open");
    try {
        await waitFor(() => mounted.container.querySelector(".project-file-row") !== null);
        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-file-row")!.click();
        });
        await waitFor(() => mounted.container.querySelectorAll(".project-file-row").length === 2);
        const rows = [...mounted.container.querySelectorAll<HTMLButtonElement>(".project-file-row")];
        await act(async () => { rows.find((row) => row.textContent?.includes("plan.md"))!.click(); });
        expect(opened).toEqual([`${web}/plan.md`]);
        await act(async () => { rows.find((row) => row.textContent?.includes("notes"))!.click(); });
        await waitFor(() => mounted.container.textContent?.includes("todo.md") ?? false);
        const listed = mounted.calls.projects.filter((call) => call.name === "list-files");
        expect(listed[listed.length - 1]!.payload.folder).toBe(`${web}/notes`);
    } finally {
        unsubscribe();
        await mounted.close();
    }
});

test("@core context files say a truncated folder lists only the first 20,000 read", async () => {
    const web = "/Users/nash/Projects/crow/web";
    const mounted = await mount({
        roots: [{ name: "web", path: web, kind: "folder" }],
        listFiles: async () => ({
            ok: true,
            value: {
                folder: web, root: web,
                files: [{ name: "plan.md", kind: "file", size: 1, modified_at: 1_000 }],
                total: 20_000, next_cursor: null, truncated: true,
            },
        }),
    }, "project-truncated");
    try {
        await waitFor(() => mounted.container.querySelector(".project-file-row") !== null);
        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-file-row")!.click();
        });
        await waitFor(() => mounted.container.querySelector(".project-files-note") !== null);
        expect(mounted.container.querySelector(".project-files-note")?.textContent)
            .toContain("this folder has more than 20,000 entries. Only the first 20,000 read are listed, newest first among them.");
    } finally {
        await mounted.close();
    }
});

test("@core context files show a list error inline", async () => {
    const web = "/Users/nash/Projects/crow/web";
    const mounted = await mount({
        roots: [{ name: "web", path: web, kind: "folder" }],
        listFiles: async () => ({ ok: false, reason: "The project files folder could not be read." }),
    }, "project-files-error");
    try {
        await waitFor(() => mounted.container.querySelector(".project-file-row") !== null);
        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-file-row")!.click();
        });
        await waitFor(() => mounted.container.querySelector(".context-error") !== null);
        expect(mounted.container.querySelector(".context-error")?.textContent)
            .toBe("The project files folder could not be read.");
    } finally {
        await mounted.close();
    }
});

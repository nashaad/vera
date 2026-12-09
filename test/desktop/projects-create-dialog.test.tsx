import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState, type ReactNode } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { GENERIC_PAGE_KIND } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { NewProjectDialog } from "../../clients/ui/src/projects/NewProjectDialog.tsx";
import { clearProjectView, projectPanelState, projectViewState } from "../../clients/ui/src/projects/selection.ts";
import { resetProjects } from "../../clients/ui/src/projects/store.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ProjectRequestName, ProjectsResult, ProjectSummary, StartProjectCoordinatorResult } from "../../clients/ui/src/protocol/projects.ts";
import { NO_SESSION_TAGS } from "../../clients/ui/src/protocol/session-tags.ts";
import type { PaneKind } from "../../clients/ui/src/registry/core.ts";
import { resetSessionTags } from "../../clients/ui/src/state/useSessionTags.ts";
import { SessionsView } from "../../clients/ui/src/views/SessionsView.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

const unavailable = new Set<string>();
const pageKinds: readonly PaneKind[] = [{ id: GENERIC_PAGE_KIND, title: "Page", icon: "page", transientTabs: true }];

interface FakeHostOptions {
    readonly existing?: readonly string[];
    readonly existingFolders?: (folders: readonly string[]) => Promise<readonly string[]>;
    readonly chosenFolder?: string;
    readonly projects?: (name: ProjectRequestName, payload: Record<string, unknown>) => Promise<ProjectsResult<unknown>>;
    readonly startProjectCoordinator?: (projectId: string) => Promise<StartProjectCoordinatorResult>;
    readonly rows?: readonly SessionRow[];
    readonly view?: ReactNode;
}

interface Mounted {
    readonly window: Window;
    readonly controller: () => LayoutController;
    readonly close: () => Promise<void>;
}

let api: { readonly controller: LayoutController } | undefined;

function Shell({ initialRows, view }: { readonly initialRows: readonly SessionRow[]; readonly view: ReactNode }) {
    const controller = useLayout(unavailable, pageKinds);
    const [rows] = useState<readonly SessionRow[]>(initialRows);
    api = { controller };
    if (!controller.loaded) return null;
    const environment = {
        connection: { phase: "attached", sessionRows: rows, sessions: rows.length },
        refreshSessions: () => {},
        showMoreSessions: () => {},
        listAgents: async () => ({}),
        getWorkRows: async () => ({ sessions: {} }),
    } as unknown as ViewEnvironment;
    const workbench: WorkbenchApi = {
        layout: controller.layout,
        dispatch: controller.dispatch,
        run: controller.run,
        hidden: new Set(),
        openMenu: () => {},
    };
    return (
        <WorkbenchContext.Provider value={workbench}>
            <RouterProvider
                commands={controller.commands}
                loaded={controller.loaded}
                workbench={controller.workbench}
                restoredSessionId={controller.restoredSessionId}
                dispatchWorkbench={controller.dispatchWorkbench}
                getWorkbench={controller.getWorkbench}
                proposeWorkbench={controller.proposeWorkbench}
            >
                <ViewEnvContext.Provider value={environment}>{view}</ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>
    );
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

async function mount(options: FakeHostOptions = {}): Promise<Mounted> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        Node: window.Node,
        Element: window.Element,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        MouseEvent: window.MouseEvent,
        KeyboardEvent: window.KeyboardEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const existingSet = new Set(options.existing ?? []);
    const bridge = {
        loadLayout: async () => undefined,
        saveLayout: async () => {},
        loadPins: async () => ({ sessions: [], projects: [] }),
        savePins: async () => {},
        loadSidebarSettings: async () => undefined,
        saveSidebarSettings: async () => {},
        loadSessionTags: async () => NO_SESSION_TAGS,
        saveSessionTags: async () => {},
        updateSessionTag: async () => NO_SESSION_TAGS,
        onEvent: () => () => {},
        existingFolders: options.existingFolders
            ?? (async (folders: readonly string[]) => folders.filter((folder) => existingSet.has(folder))),
        chooseFolder: async () => options.chosenFolder,
        pathForFile: (file: File) => (file as unknown as { path?: string }).path,
        projects: options.projects ?? (async () => ({ ok: true, value: { projects: [], total: 0, next_cursor: null } })),
        startProjectCoordinator: options.startProjectCoordinator ?? (async () => ({ ok: true, agentId: "coord-1", workspace: "/tmp/coord-storage" })),
    } as unknown as DesktopBridge;
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: bridge });

    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => {
        root.render(<Shell initialRows={options.rows ?? []} view={options.view ?? <SessionsView visible />} />);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return {
        window,
        controller: () => {
            if (api === undefined) throw new Error("The shell did not render.");
            return api.controller;
        },
        close: async () => {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

interface HarnessOutcome {
    readonly created: { readonly project: ProjectSummary; readonly agentId: string; readonly workspace: string }[];
    readonly closed: number;
}

let setHarnessShown: ((shown: boolean) => void) | undefined;

function DialogHarness({ outcome }: { readonly outcome: HarnessOutcome }) {
    const [shown, setShown] = useState(true);
    setHarnessShown = setShown;
    if (!shown) return null;
    const bridge = (window as unknown as { veraDesktop?: DesktopBridge }).veraDesktop;
    return (
        <NewProjectDialog
            bridge={bridge}
            onCreated={(project, agentId, workspace) => outcome.created.push({ project, agentId, workspace })}
            onClose={() => { outcome.closed += 1; setShown(false); }}
            onProjectsChanged={() => {}}
        />
    );
}

const mounted: Mounted[] = [];

function keep(value: Mounted): Mounted {
    mounted.push(value);
    return value;
}

afterEach(async () => {
    while (mounted.length > 0) await mounted.pop()!.close();
    api = undefined;
    clearProjectView();
    resetProjects();
    resetSessionTags();
    chatTabs.reset();
    pageTabs.reset();
});

async function setInput(win: Window, selector: string, value: string): Promise<void> {
    const element = win.document.querySelector(selector) as unknown as HTMLInputElement | HTMLTextAreaElement;
    const proto = element.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
        element.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
}

function buttonNamed(win: Window, label: string): HTMLButtonElement {
    const found = [...win.document.querySelectorAll("button")].find((button) => button.textContent?.trim() === label);
    if (found === undefined) throw new Error(`Missing button "${label}"`);
    return found as unknown as HTMLButtonElement;
}

async function addFolder(view: Mounted): Promise<void> {
    await act(async () => {
        buttonNamed(view.window, "Add folder").click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

test("@core dialog adds a folder, creates with it, and opens the coordinator", async () => {
    const listProjects: ProjectSummary[] = [];
    const calls: string[] = [];
    let releaseCreate: (() => void) | undefined;
    let creates = 0;

    const view = keep(await mount({
        existing: ["/tmp/work"],
        chosenFolder: "/tmp/work",
        rows: [{
            id: "s-1",
            name: "Existing",
            workspace: "/tmp/work",
            status: "idle",
            live: true,
            chat: false,
            updatedAt: 10,
        }],
        projects: async (name, payload) => {
            if (name === "list") {
                return { ok: true, value: { projects: [...listProjects], total: listProjects.length, next_cursor: null } };
            }
            if (name === "create") {
                creates += 1;
                calls.push(`create:${String(payload.title)}:${String(payload.ask ?? "")}:${JSON.stringify(payload.folders ?? null)}`);
                await new Promise<void>((resolve) => { releaseCreate = resolve; });
                const created: ProjectSummary = {
                    id: "proj_01J00000000000000000000010",
                    title: String(payload.title),
                    created_at: 20,
                    updated_at: 20,
                    session_count: 1,
                    coordinator_count: 1,
                    sessions: [{ id: "coord-10", role: "coordinator" }],
                };
                listProjects.unshift(created);
                return { ok: true, value: { id: created.id } };
            }
            return { ok: false, reason: "unsupported" };
        },
        startProjectCoordinator: async (projectId) => {
            calls.push(`start:${projectId}`);
            return { ok: true, agentId: "coord-10", workspace: "/tmp/work" };
        },
    }));

    const trigger = view.window.document.querySelector('[aria-label="New project"]') as unknown as HTMLElement | null;
    expect(trigger).not.toBeNull();
    await act(async () => {
        trigger!.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') !== null);

    // A folder is optional: the dialog lists none and Create only waits for a name.
    expect(view.window.document.querySelector(".project-dialog-folders")).toBeNull();
    const createBtn = buttonNamed(view.window, "Create");
    expect(createBtn.disabled).toBe(false);

    await addFolder(view);
    expect(view.window.document.querySelector('[aria-label="Remove /tmp/work"]')).not.toBeNull();

    await setInput(view.window, 'input[placeholder="Project title"]', "Chart the shoals");
    await setInput(view.window, 'textarea', "Map the tide");

    // Double click while running must stay disabled and submit only once.
    await act(async () => {
        createBtn.click();
        createBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(createBtn.disabled).toBe(true);
    expect(creates).toBe(1);

    releaseCreate?.();
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') === null);

    expect(calls).toEqual([
        'create:Chart the shoals:Map the tide:["/tmp/work"]',
        "start:proj_01J00000000000000000000010",
    ]);
    await waitFor(() => view.window.document.querySelector('[data-project="proj_01J00000000000000000000010"]') !== null);
    const layout = view.controller().workbench.layout;
    expect(layout.locations.rightPane.visible).toBe(true);
    expect(layout.panes.center.tabs).toHaveLength(1);
    expect(chatTabs.snapshot().get(layout.panes.center.active!)?.agentId).toBe("coord-10");
    expect(projectViewState()?.coordinatorId).toBe("coord-10");
    expect(projectPanelState()).toMatchObject({ coordinatorId: "coord-10", panel: "threads" });

    // Clicking the newly created row focuses the open coordinator tab instead of opening duplicates.
    const chatCount = chatTabs.snapshot().size;
    await act(async () => {
        (view.window.document.querySelector('[data-project="proj_01J00000000000000000000010"]') as unknown as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(chatTabs.snapshot().size).toBe(chatCount);
    expect(view.controller().workbench.layout.panes.center.tabs).toHaveLength(1);
});

test("@core dialog creates with only a name and can remove an added folder", async () => {
    const payloads: Record<string, unknown>[] = [];
    const view = keep(await mount({
        chosenFolder: "/tmp/work",
        projects: async (name, payload) => {
            if (name === "list") return { ok: true, value: { projects: [], total: 0, next_cursor: null } };
            payloads.push(payload);
            return { ok: true, value: { id: "proj_01J00000000000000000000011" } };
        },
    }));
    await act(async () => {
        (view.window.document.querySelector('[aria-label="New project"]') as unknown as HTMLElement).click();
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') !== null);

    await addFolder(view);
    expect((view.window.document.querySelector(".project-dialog-folder-path") as unknown as HTMLElement).textContent).toBe("/tmp/work");
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Remove /tmp/work"]') as unknown as HTMLElement).click();
    });
    expect(view.window.document.querySelector(".project-dialog-folders")).toBeNull();

    await setInput(view.window, 'input[placeholder="Project title"]', "Crow");
    await act(async () => {
        buttonNamed(view.window, "Create").click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') === null);
    expect(payloads).toEqual([{ title: "Crow" }]);
});

test("@core dialog accepts folders dropped on the form", async () => {
    const view = keep(await mount({
        projects: async (name) => {
            if (name === "list") return { ok: true, value: { projects: [], total: 0, next_cursor: null } };
            return { ok: true, value: { id: "proj_01J00000000000000000000012" } };
        },
    }));
    await act(async () => {
        (view.window.document.querySelector('[aria-label="New project"]') as unknown as HTMLElement).click();
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') !== null);

    const form = view.window.document.querySelector(".project-dialog-form") as unknown as HTMLElement;
    const event = new view.window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files: [{ path: "/tmp/dropped" }] } });
    await act(async () => {
        form.dispatchEvent(event);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect((view.window.document.querySelector(".project-dialog-folder-path") as unknown as HTMLElement).textContent).toBe("/tmp/dropped");
});

test("@core dialog shows too-long title, too-long ask, and project cap errors while keeping typed text", async () => {
    const view = keep(await mount({
        projects: async (name) => {
            if (name === "list") return { ok: true, value: { projects: [], total: 0, next_cursor: null } };
            return { ok: false, reason: "project limit of 1000 reached" };
        },
    }));

    await act(async () => {
        (view.window.document.querySelector('[aria-label="New project"]') as unknown as HTMLElement).click();
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') !== null);
    const createBtn = buttonNamed(view.window, "Create");

    const longTitle = "t".repeat(201);
    await setInput(view.window, 'input[placeholder="Project title"]', longTitle);
    await setInput(view.window, "textarea", "Short ask");
    await act(async () => {
        createBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="alert"]')?.textContent === "Project title must be 200 bytes or less.");
    expect((view.window.document.querySelector('input[placeholder="Project title"]') as unknown as HTMLInputElement).value).toBe(longTitle);
    expect((view.window.document.querySelector("textarea") as unknown as HTMLTextAreaElement).value).toBe("Short ask");

    const longAsk = "a".repeat(2049);
    await setInput(view.window, 'input[placeholder="Project title"]', "Crow");
    await setInput(view.window, "textarea", longAsk);
    await act(async () => {
        createBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="alert"]')?.textContent === "Project ask must be 2048 bytes or less.");
    expect((view.window.document.querySelector("textarea") as unknown as HTMLTextAreaElement).value).toBe(longAsk);

    await setInput(view.window, "textarea", "Valid ask");
    await act(async () => {
        createBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="alert"]')?.textContent === "You have reached the 1000 project limit.");
    expect((view.window.document.querySelector('input[placeholder="Project title"]') as unknown as HTMLInputElement).value).toBe("Crow");
    expect((view.window.document.querySelector("textarea") as unknown as HTMLTextAreaElement).value).toBe("Valid ask");
});

test("@core errors keep typed text and a partial start failure switches the action to Start coordinator", async () => {
    const listProjects: ProjectSummary[] = [];
    let creates = 0;
    const starts: string[] = [];
    let failStart = true;

    const view = keep(await mount({
        projects: async (name, payload) => {
            if (name === "list") {
                return { ok: true, value: { projects: [...listProjects], total: listProjects.length, next_cursor: null } };
            }
            creates += 1;
            const created: ProjectSummary = {
                id: "proj_01J00000000000000000000013",
                title: String(payload.title),
                created_at: 30,
                updated_at: 30,
                session_count: 0,
                coordinator_count: 0,
                sessions: [],
            };
            listProjects.unshift(created);
            return { ok: true, value: { id: created.id } };
        },
        startProjectCoordinator: async (projectId) => {
            starts.push(projectId);
            if (failStart) return { ok: false, reason: "Session workspace is unavailable: /tmp/bad" };
            listProjects[0] = {
                ...listProjects[0]!,
                session_count: 1,
                coordinator_count: 1,
                sessions: [{ id: "coord-13", role: "coordinator" }],
            };
            return { ok: true, agentId: "coord-13", workspace: "/tmp/coord-storage" };
        },
    }));

    await act(async () => {
        (view.window.document.querySelector('[aria-label="New project"]') as unknown as HTMLElement).click();
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') !== null);

    // Submit with a name but no folder, and keep the typed ask on the validation error.
    const createBtn = buttonNamed(view.window, "Create");
    await setInput(view.window, "textarea", "Keep this ask");
    await act(async () => {
        createBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="alert"]')?.textContent === "Enter a project title.");
    expect((view.window.document.querySelector("textarea") as unknown as HTMLTextAreaElement).value).toBe("Keep this ask");

    // Enter valid title; create succeeds, coordinator start fails.
    await setInput(view.window, 'input[placeholder="Project title"]', "Rookery");
    await act(async () => {
        createBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="alert"]')?.textContent?.includes("coordinator did not start") ?? false);
    expect(view.window.document.querySelector('[role="alert"]')?.textContent).toBe(
        "The project was created, but its coordinator did not start: Session workspace is unavailable: /tmp/bad.",
    );
    expect(creates).toBe(1);
    expect((view.window.document.querySelector('input[placeholder="Project title"]') as unknown as HTMLInputElement).value).toBe("Rookery");
    expect((view.window.document.querySelector("textarea") as unknown as HTMLTextAreaElement).value).toBe("Keep this ask");
    expect((view.window.document.querySelector('input[placeholder="Project title"]') as unknown as HTMLInputElement).disabled).toBe(true);

    failStart = false;
    const retryBtn = buttonNamed(view.window, "Start coordinator");
    await waitFor(() => !retryBtn.disabled);
    await act(async () => {
        retryBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') === null);
    expect(creates).toBe(1);
    expect(starts).toEqual(["proj_01J00000000000000000000013", "proj_01J00000000000000000000013"]);
});

test("@core Escape and outside click close without creating and release the Escape listener", async () => {
    let creates = 0;
    let closes = 0;

    function Harness() {
        const [open, setOpen] = useState(true);
        const bridge = {
            existingFolders: async (folders: readonly string[]) => folders,
            chooseFolder: async () => undefined,
            pathForFile: () => undefined,
            onEvent: () => () => {},
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000014" } };
            },
            startProjectCoordinator: async () => ({ ok: true, agentId: "c", workspace: "/tmp/coord-storage" }),
        } as unknown as DesktopBridge;
        return open ? (
            <NewProjectDialog
                bridge={bridge}
                onCreated={() => {}}
                onClose={() => {
                    closes += 1;
                    setOpen(false);
                }}
            />
        ) : null;
    }

    const view = keep(await mount({ view: <Harness /> }));
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') !== null);
    expect(view.window.document.querySelector(".project-dialog-folders")).toBeNull();

    await act(async () => {
        view.window.dispatchEvent(new view.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.window.document.querySelector('[role="dialog"]')).toBeNull();
    expect(closes).toBe(1);

    // Pressing Escape again after close must not trigger the dialog's listener.
    await act(async () => {
        view.window.dispatchEvent(new view.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(closes).toBe(1);
    expect(creates).toBe(0);

    const second = keep(await mount({
        projects: async (name) => {
            if (name === "list") return { ok: true, value: { projects: [], total: 0, next_cursor: null } };
            creates += 1;
            return { ok: true, value: { id: "proj_01J00000000000000000000015" } };
        },
    }));
    await act(async () => {
        (second.window.document.querySelector('[aria-label="New project"]') as unknown as HTMLElement).click();
    });
    await waitFor(() => second.window.document.querySelector(".sheet-scrim") !== null);
    await act(async () => {
        (second.window.document.querySelector(".sheet-scrim") as unknown as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(second.window.document.querySelector('[role="dialog"]')).toBeNull();
    expect(creates).toBe(0);
});

test("@core a failed folder check shows its own message and sends no create request", async () => {
    let failChecks = false;
    let creates = 0;
    const view = keep(await mount({
        chosenFolder: "/tmp/work",
        existingFolders: async (folders) => {
            if (failChecks) throw new Error("The folder check failed.");
            return folders;
        },
        projects: async (name) => {
            if (name === "list") return { ok: true, value: { projects: [], total: 0, next_cursor: null } };
            creates += 1;
            return { ok: true, value: { id: "proj_01J00000000000000000000016" } };
        },
    }));

    await act(async () => {
        (view.window.document.querySelector('[aria-label="New project"]') as unknown as HTMLElement).click();
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"]') !== null);
    await setInput(view.window, 'input[placeholder="Project title"]', "Crow");
    await addFolder(view);

    failChecks = true;
    await act(async () => {
        buttonNamed(view.window, "Create").click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="alert"]')?.textContent === "Vera could not check the folders. Try again.");
    expect(creates).toBe(0);
    expect(view.window.document.querySelector('[aria-label="Remove /tmp/work"]')).not.toBeNull();
});

async function openHarnessDialog(view: Mounted): Promise<void> {
    await waitFor(() => view.window.document.querySelector('input[placeholder="Project title"]') !== null);
    await setInput(view.window, 'input[placeholder="Project title"]', "Chart the shoals");
    await setInput(view.window, 'textarea', "Map the tide");
}

test("@core dialog reports the created project once when it unmounts mid-create", async () => {
    const outcome: HarnessOutcome = { created: [], closed: 0 };
    const calls: string[] = [];
    let releaseCreate: (() => void) | undefined;
    const view = keep(await mount({
        projects: async (name, payload) => {
            if (name === "list") return { ok: true, value: { projects: [], total: 0, next_cursor: null } };
            if (name === "create") {
                calls.push(`create:${String(payload.title)}`);
                await new Promise<void>((resolve) => { releaseCreate = resolve; });
                return { ok: true, value: { id: "proj_01J00000000000000000000020" } };
            }
            return { ok: false, reason: "unsupported" };
        },
        startProjectCoordinator: async (projectId) => {
            calls.push(`start:${projectId}`);
            return { ok: true, agentId: "coord-20", workspace: "/tmp/coord-storage" };
        },
        view: <DialogHarness outcome={outcome} />,
    }));
    await openHarnessDialog(view);
    await act(async () => {
        buttonNamed(view.window, "Create").click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => releaseCreate !== undefined);

    await act(async () => { setHarnessShown?.(false); });
    expect(view.window.document.querySelector('[role="dialog"]') === null).toBe(true);

    await act(async () => {
        releaseCreate?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => outcome.created.length === 1);

    expect(calls).toEqual(["create:Chart the shoals", "start:proj_01J00000000000000000000020"]);
    expect(outcome.created).toHaveLength(1);
    expect(outcome.created[0]!.project.id).toBe("proj_01J00000000000000000000020");
    expect(outcome.created[0]!.project.title).toBe("Chart the shoals");
    expect(outcome.created[0]!.agentId).toBe("coord-20");
    expect(outcome.created[0]!.workspace).toBe("/tmp/coord-storage");
    expect(outcome.closed).toBe(0);
});

test("@core dialog closes and reports the created project once when it is still mounted", async () => {
    const outcome: HarnessOutcome = { created: [], closed: 0 };
    let releaseCreate: (() => void) | undefined;
    const view = keep(await mount({
        projects: async (name) => {
            if (name === "list") return { ok: true, value: { projects: [], total: 0, next_cursor: null } };
            if (name === "create") {
                await new Promise<void>((resolve) => { releaseCreate = resolve; });
                return { ok: true, value: { id: "proj_01J00000000000000000000021" } };
            }
            return { ok: false, reason: "unsupported" };
        },
        startProjectCoordinator: async () => ({ ok: true, agentId: "coord-21", workspace: "/tmp/coord-storage" }),
        view: <DialogHarness outcome={outcome} />,
    }));
    await openHarnessDialog(view);
    await act(async () => {
        buttonNamed(view.window, "Create").click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => releaseCreate !== undefined);
    await act(async () => {
        releaseCreate?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => outcome.created.length === 1);
    expect(outcome.closed).toBe(1);
    expect(outcome.created[0]!.project.id).toBe("proj_01J00000000000000000000021");
    expect(view.window.document.querySelector('[role="dialog"]')).toBeNull();
});

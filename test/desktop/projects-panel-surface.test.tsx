import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import type { ProjectPanelCommandBody, ProjectPanelSnapshot } from "../../clients/ui/src/projects/panel-protocol.ts";
import { ProjectPanelSurface } from "../../clients/ui/src/projects/ProjectPanelSurface.tsx";

function base(): ProjectPanelSnapshot {
    return {
        version: 1,
        project: { id: "project-1", title: "Crow chart", coordinatorId: "coord" },
        panel: "threads",
        theme: { attributes: {}, variables: {} },
        threads: [],
        context: {
            description: { saving: false, saveToken: 0 },
            folders: { status: "ready", folders: [], busy: false },
            artifacts: { available: false, rows: [] },
            roots: { rows: [], loading: false },
            files: { rows: [], page: 0, hasPreviousPage: false, hasNextPage: false, truncated: false, loading: false },
        },
    };
}

async function mount(snapshot: ProjectPanelSnapshot): Promise<{
    readonly container: HTMLElement;
    readonly commands: ProjectPanelCommandBody[];
    readonly close: () => Promise<void>;
}> {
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
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    // Happy-dom shares the element classes across windows, so an earlier file's rect patch can
    // still be on the prototype here; the panel's own coordinates start from zero.
    const pristineRect = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getBoundingClientRect");
    Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }),
    });
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const commands: ProjectPanelCommandBody[] = [];
    await act(async () => {
        root.render(<ProjectPanelSurface snapshot={snapshot} onCommand={(command) => commands.push(command)} />);
    });
    return {
        container: container as unknown as HTMLElement,
        commands,
        close: async () => {
            await act(async () => { root.unmount(); });
            if (pristineRect === undefined) Reflect.deleteProperty(window.HTMLElement.prototype, "getBoundingClientRect");
            else Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", pristineRect);
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
                else Object.defineProperty(globalThis, key, descriptor);
            }
        },
    };
}

function threadsSnapshot(): ProjectPanelSnapshot {
    return {
        ...base(),
        threads: [{
            id: "working",
            title: "Working",
            threads: [
                { id: "t1", name: "Fix the buttons", summary: "Buttons lost their labels", group: "working", updatedAt: 1_000, unread: true, resolved: true },
                { id: "t2", name: "Read the log", summary: "Find the crash", group: "waiting", updatedAt: 2_000, unread: false, resolved: false },
            ],
        }],
    };
}

test("@core panel surface renders thread rows from a snapshot and emits open and menu commands", async () => {
    const mounted = await mount(threadsSnapshot());
    try {
        expect(mounted.container.querySelector("[data-project-panel='threads']")).not.toBeNull();
        const rows = [...mounted.container.querySelectorAll(".thread-row")];
        expect(rows).toHaveLength(2);
        expect(rows[0]!.querySelector(".thread-row-title")?.textContent).toBe("Fix the buttons");
        expect(rows[0]!.querySelector(".thread-row-summary")?.textContent).toBe("Buttons lost their labels");
        expect(rows[0]!.querySelector(".thread-unread")).not.toBeNull();
        expect(rows[1]!.querySelector(".thread-unread")).toBeNull();
        expect(rows[0]!.querySelector(".thread-resolved-mark")).not.toBeNull();
        expect(rows[1]!.querySelector(".thread-resolved-mark")).toBeNull();

        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".thread-row-main")!.click();
        });
        expect(mounted.commands).toEqual([{ type: "openThread", threadId: "t1" }]);

        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".thread-row-more")!.click();
        });
        expect(mounted.commands[1]).toEqual({ type: "threadMenu", threadId: "t1", anchor: { x: 0, y: 0 } });
    } finally {
        await mounted.close();
    }
});

function contextSnapshot(removing?: string): ProjectPanelSnapshot {
    const folder = "/Users/nash/Projects/crow";
    return {
        ...base(),
        panel: "context",
        context: {
            description: { text: "## Goals\nShip the panel", version: "v1", saving: false, saveToken: 0 },
            folders: { status: "ready", folders: [folder], busy: false, ...(removing === undefined ? {} : { removing }) },
            artifacts: { available: true, rows: [{ sessionId: "s1", name: "plan.md", title: "Plan", updatedAt: 5 }] },
            roots: { rows: [{ name: "web", path: "/Users/nash/Projects/crow/web", kind: "folder" }], loading: false },
            files: { rows: [], page: 0, hasPreviousPage: false, hasNextPage: false, truncated: false, loading: false },
        },
    };
}

test("@core panel surface renders context from a snapshot and emits folder and file commands", async () => {
    const mounted = await mount(contextSnapshot());
    try {
        expect(mounted.container.querySelector("[data-project-panel='context']")).not.toBeNull();
        expect(mounted.container.querySelector(".project-instructions-text")?.textContent).toContain("Ship the panel");
        const folderButton = mounted.container.querySelector<HTMLButtonElement>(".project-folder-path")!;
        expect(folderButton.textContent).toBe("~/Projects/crow");

        await act(async () => { folderButton.click(); });
        expect(mounted.commands.at(-1)).toEqual({ type: "revealFolder", folder: "/Users/nash/Projects/crow" });

        await act(async () => {
            [...mounted.container.querySelectorAll<HTMLButtonElement>("button")]
                .find((button) => button.textContent === "Add folder")!.click();
        });
        expect(mounted.commands.at(-1)).toEqual({ type: "addFolder" });

        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-folder-remove")!.click();
        });
        expect(mounted.commands.at(-1)).toEqual({ type: "requestRemoveFolder", folder: "/Users/nash/Projects/crow" });

        const root = [...mounted.container.querySelectorAll<HTMLButtonElement>(".project-file-row")]
            .find((button) => button.textContent?.includes("web"))!;
        await act(async () => { root.click(); });
        expect(mounted.commands.at(-1)).toEqual({ type: "enterRoot", path: "/Users/nash/Projects/crow/web" });

        const artifact = [...mounted.container.querySelectorAll<HTMLButtonElement>(".project-file-row")]
            .find((button) => button.textContent?.includes("Plan"))!;
        await act(async () => { artifact.click(); });
        expect(mounted.commands.at(-1)).toEqual({ type: "openArtifact", sessionId: "s1", name: "plan.md" });
    } finally {
        await mounted.close();
    }
});

test("@core panel surface shows the folder removal confirmation from the snapshot and emits confirm or cancel", async () => {
    const folder = "/Users/nash/Projects/crow";
    const mounted = await mount(contextSnapshot(folder));
    try {
        const dialog = mounted.container.querySelector('[role="alertdialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog?.textContent).toContain("The project's permission to start threads");
        const buttons = [...mounted.container.querySelectorAll<HTMLButtonElement>(".project-folder-confirm-actions button")];

        await act(async () => { buttons.find((button) => button.textContent === "Cancel")!.click(); });
        expect(mounted.commands.at(-1)).toEqual({ type: "cancelRemoveFolder" });

        await act(async () => {
            mounted.container.querySelector<HTMLButtonElement>(".project-folder-confirm-remove")!.click();
        });
        expect(mounted.commands.at(-1)).toEqual({ type: "confirmRemoveFolder", folder });
    } finally {
        await mounted.close();
    }
});

test("@core panel surface emits rename and description save from the context view", async () => {
    const mounted = await mount(contextSnapshot());
    try {
        const buttons = () => [...mounted.container.querySelectorAll<HTMLButtonElement>("button")];
        const rename = buttons().find((button) => button.textContent === "Rename")!;
        await act(async () => { rename.click(); });
        expect(mounted.commands.at(-1)).toEqual({ type: "requestRenameProject" });

        const edit = buttons().find((button) => button.textContent === "Edit")!;
        await act(async () => { edit.click(); });
        const textarea = mounted.container.querySelector<HTMLTextAreaElement>(".project-description-input");
        expect(textarea?.value).toBe("## Goals\nShip the panel");

        const save = buttons().find((button) => button.textContent === "Save")!;
        await act(async () => { save.click(); });
        expect(mounted.commands.at(-1)).toEqual({ type: "saveDescription", text: "## Goals\nShip the panel", version: "v1" });
    } finally {
        await mounted.close();
    }
});

test("@core panel surface renders the empty thread state and the idle folder state", async () => {
    const snapshot: ProjectPanelSnapshot = {
        ...contextSnapshot(),
        context: { ...contextSnapshot().context, folders: { status: "idle", folders: [], busy: false } },
    };
    const mounted = await mount(snapshot);
    try {
        expect(mounted.container.textContent).toContain("Loading folders.");
    } finally {
        await mounted.close();
    }
    const empty = await mount({ ...base(), threads: [] });
    try {
        expect(empty.container.textContent).toContain("No threads yet.");
    } finally {
        await empty.close();
    }
});

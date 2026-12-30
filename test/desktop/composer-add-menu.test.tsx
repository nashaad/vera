import { expect, test } from "bun:test";
import { act } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { NewChatComposer } from "../../clients/ui/src/composer/NewChatComposer.tsx";
import { holdFirstTurn } from "../../clients/ui/src/composer/newAgent.ts";
import { SessionComposer } from "../../clients/ui/src/composer/SessionComposer.tsx";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { NO_AGENT_START } from "../../clients/ui/src/session/agentGate.ts";
import { HOST_CAPABILITY_SESSION_FOLDERS, type SessionWatch } from "../../clients/ui/src/session/model.ts";
import { takePendingPrompt } from "../../clients/ui/src/session/pendingPrompt.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { installDOM } from "../dom.ts";

interface Sent {
    readonly type: string;
    readonly requestId?: string;
    readonly path?: string;
    readonly content?: string;
}

interface Fixture {
    readonly sent: Sent[];
    // Renders the composer of the running chat, or New Chat, with what the watch now says.
    readonly show: (watch?: Partial<SessionWatch>) => Promise<void>;
    readonly click: (label: string) => Promise<void>;
    readonly labels: () => readonly string[];
    readonly text: () => string;
    readonly input: () => HTMLTextAreaElement;
    readonly cleanup: () => Promise<void>;
}

interface FixtureOptions {
    readonly kind: "session" | "new";
    readonly agentId?: string;
    readonly picked?: readonly string[];
    readonly supported?: boolean;
    readonly created?: string;
}

async function fixture({ kind, agentId = "add-menu", picked = [], supported = true, created }: FixtureOptions): Promise<Fixture> {
    const restoreDOM = installDOM();
    const globals: Record<string, unknown> = {
        IS_REACT_ACT_ENVIRONMENT: true,
        ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    };
    const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

    const bridge = {
        reportComposerDraft: () => {},
        chooseImages: async () => ["/work/app/notes.txt"],
        chooseFolder: async () => "/work/app",
        chooseFolders: async () => picked,
        sessionFoldersSupported: async () => supported,
        checkComposerFile: async () => ({ kind: "file" as const }),
        prepareComposerFiles: async (paths: readonly string[]) => ({ paths }),
        readBranch: async () => undefined,
        readFolderCustomizations: async () => ({
            ok: true, agents: [], sources: [], startsOn: "vera", warnings: [], skillWarnings: [], folderMissing: false,
            skills: [{ name: "sail", description: "Sail the reef", manualOnly: false }],
        }),
        existingFolders: async (folders: readonly string[]) => folders,
        createSession: async () => created === undefined
            ? { ok: false as const, reason: "not used" }
            : { ok: true as const, agentId: created, workspace: "/work/app" },
        readModelSettings: async () => ({ ok: false as const, reason: "not used" }),
        readNewSessionAgents: async () => ({ ok: false as const, reason: "not used" }),
        onEvent: () => () => {},
    } as unknown as DesktopBridge;
    const environment = { connection: { phase: "attached", sessionRows: [] }, listAgents: async () => ({ agents: [] }) } as unknown as ViewEnvironment;
    const workbench = initialWorkbenchState(defaultLayout());
    const workbenchApi = {
        layout: resolveLayout(defaultLayout(), { containers: [], views: [] }),
        dispatch: () => {},
        run: () => {},
        hidden: new Set<string>(),
    } as unknown as WorkbenchApi;
    const container = document.createElement("div");
    document.body.append(container);
    const sent: Sent[] = [];
    const commands = new CommandRegistry();
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container);
    const composer = (watch: Partial<SessionWatch>) => kind === "new"
        ? <NewChatComposer mode="new" bridge={bridge} folder="/work/app" />
        : <SessionComposer mode="session" bridge={bridge} agentId={agentId} folder="/work/app" chat={false}
            watch={{ ...initialWatch(agentId), phase: "attached", capabilities: [HOST_CAPABILITY_SESSION_FOLDERS], ...watch }}
            send={(line) => sent.push(JSON.parse(line) as Sent)} onMoved={() => {}} onMoveRefused={() => {}} agentStart={NO_AGENT_START} />;

    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
    const name = (button: HTMLButtonElement) => button.getAttribute("aria-label") ?? button.textContent ?? "";

    return {
        sent,
        async show(watch = {}) {
            await act(async () => {
                root.render(
                    <RouterProvider commands={commands} loaded workbench={workbench} restoredSessionId={undefined}
                        dispatchWorkbench={() => {}} getWorkbench={() => workbench} proposeWorkbench={() => workbench}>
                        <WorkbenchContext.Provider value={workbenchApi}>
                            <ViewEnvContext.Provider value={environment}>{composer(watch)}</ViewEnvContext.Provider>
                        </WorkbenchContext.Provider>
                    </RouterProvider>,
                );
            });
        },
        async click(label) {
            const button = buttons().find((candidate) => name(candidate).startsWith(label));
            if (button === undefined) throw new Error(`No button: ${label}`);
            await act(async () => { button.click(); });
        },
        labels: () => [...container.querySelectorAll<HTMLButtonElement>('.add-menu [role="menuitem"]')]
            .map((row) => row.querySelector(".add-menu-label")!.textContent!),
        text: () => container.textContent ?? "",
        input: () => container.querySelector("textarea")!,
        async cleanup() {
            await act(async () => root.unmount());
            container.remove();
            restoreDOM();
            for (const [key, descriptor] of previous) {
                if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
                else Object.defineProperty(globalThis, key, descriptor);
            }
        },
    };
}

const prompts = (sent: readonly Sent[]) => sent.filter((line) => line.type === "prompt");
const adds = (sent: readonly Sent[]) => sent.filter((line) => line.type === "add_session_folder");

test("@core a prompt from New Chat waits until the session has its folders", async () => {
    holdFirstTurn("held-first", undefined, { text: "Read the other repo.", images: [], addedFolders: ["/work/lib", "/work/docs"] });
    const view = await fixture({ kind: "session", agentId: "held-first" });
    try {
        await view.show();
        expect(adds(view.sent).map((line) => line.path)).toEqual(["/work/lib"]);
        expect(prompts(view.sent)).toEqual([]);
        expect(view.input().placeholder).toBe("Adding folders");

        await view.show({ foldersRequestId: adds(view.sent)[0]!.requestId! });
        expect(adds(view.sent).map((line) => line.path)).toEqual(["/work/lib", "/work/docs"]);
        expect(prompts(view.sent)).toEqual([]);

        await view.show({ foldersRequestId: adds(view.sent)[1]!.requestId! });
        expect(prompts(view.sent).map((line) => line.content)).toEqual(["Read the other repo."]);
    } finally {
        await view.cleanup();
    }
});

test("@core a folder refused before the first turn gives the prompt back unsent", async () => {
    holdFirstTurn("held-refused", undefined, { text: "Read the other repo.", images: [], addedFolders: ["/home/me", "/work/docs"] });
    const view = await fixture({ kind: "session", agentId: "held-refused" });
    try {
        await view.show();
        await view.show({ folderRefusals: [{ requestId: adds(view.sent)[0]!.requestId!, reason: "home" }] });
        await view.show({ foldersRequestId: adds(view.sent)[1]!.requestId! });
        expect(prompts(view.sent)).toEqual([]);
        expect(view.input().value).toBe("Read the other repo.");
        expect(view.text()).toContain("The message was not sent. me: Your home folder cannot be added.");
    } finally {
        await view.cleanup();
    }
});

test("@core the add menu offers folders only where the host has them", async () => {
    const view = await fixture({ kind: "session" });
    try {
        await view.show();
        await view.click("Add");
        expect(view.labels()).toEqual(["Add files or photos", "Add folder", "Slash commands", "Plugins", "Permission mode"]);
        await view.show({ capabilities: [] });
        expect(view.labels()).toEqual(["Add files or photos", "Slash commands", "Plugins", "Permission mode"]);
    } finally {
        await view.cleanup();
    }
});

test("@core New Chat holds attached files and added folders together, in either order", async () => {
    for (const [order, created] of [[["Add files or photos", "Add folder"], "files-then-folders"], [["Add folder", "Add files or photos"], "folders-then-files"]] as const) {
        const view = await fixture({ kind: "new", picked: ["/work/lib", "/work/docs"], created });
        try {
            await view.show();
            for (const row of order) {
                await view.click("Add");
                await view.click(row);
            }
            expect(view.text()).toContain("app +2");
            expect(view.text()).toContain("notes.txt");
            await act(async () => {
                const input = view.input();
                Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, "Compare them.");
                input.dispatchEvent(new Event("input", { bubbles: true }));
            });
            await view.click("Send");
            expect(takePendingPrompt(created)).toMatchObject({ files: ["/work/app/notes.txt"], addedFolders: ["/work/lib", "/work/docs"] });
        } finally {
            await view.cleanup();
        }
    }
});

test("@core a running chat keeps its attached files while folders are added", async () => {
    const view = await fixture({ kind: "session", picked: ["/work/lib", "/work/docs"] });
    try {
        await view.show();
        await view.click("Add");
        await view.click("Add files or photos");
        await view.click("Add");
        await view.click("Add folder");
        expect(adds(view.sent).map((line) => line.path)).toEqual(["/work/lib", "/work/docs"]);
        expect(view.text()).toContain("notes.txt");

        await view.show({ folderRefusals: adds(view.sent).map((line) => ({ requestId: line.requestId!, reason: "missing" })) });
        expect(view.text()).toContain("lib: ");
        expect(view.text()).toContain("docs: ");
    } finally {
        await view.cleanup();
    }
});

const press = async (target: Element | null, key: string, init: KeyboardEventInit = {}) => {
    await act(async () => { target!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init })); });
};

test("@core the attach shortcut works while the add menu is open", async () => {
    const view = await fixture({ kind: "session" });
    try {
        await view.show();
        await view.click("Add");
        const command = process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true };
        await press(document.activeElement, "u", command);
        expect(view.labels()).toEqual([]);
        expect(view.text()).toContain("notes.txt");
    } finally {
        await view.cleanup();
    }
});

test("@core Escape and Left in a submenu go back to its row", async () => {
    const view = await fixture({ kind: "session" });
    try {
        await view.show();
        for (const key of ["Escape", "ArrowLeft"]) {
            await view.click("Add");
            await view.click("Plugins");
            const inside = document.querySelector<HTMLElement>('.add-submenu button[role="menuitem"]')!;
            inside.focus();
            await press(inside, key);
            expect(view.labels()).toContain("Plugins");
            expect(document.querySelector(".add-submenu")).toBeNull();
            expect(document.activeElement?.textContent).toStartWith("Plugins");
            await press(document.activeElement, "Escape");
            expect(view.labels()).toEqual([]);
        }
    } finally {
        await view.cleanup();
    }
});

test("@core skills are offered only where a skill command can be sent", async () => {
    for (const kind of ["session", "new"] as const) {
        const view = await fixture({ kind });
        try {
            await view.show();
            await view.click("Add");
            await view.click("Plugins");
            const menu = document.querySelector(".plugins-submenu")!;
            expect(menu.textContent!.includes("Sail the reef")).toBe(kind === "session");
            expect(menu.textContent).toContain("Manage plugins");
        } finally {
            await view.cleanup();
        }
    }
});

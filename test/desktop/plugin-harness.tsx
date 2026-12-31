import { expect } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { currentToasts, dismissToast } from "../../clients/ui/src/overlays/toasts.ts";
import { useLayout } from "../../clients/ui/src/layout/useLayout.ts";
import { PluginDetailPage } from "../../clients/ui/src/pages/PluginDetailPage.tsx";
import { PluginsPage } from "../../clients/ui/src/pages/PluginsPage.tsx";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopExtensionEntry } from "../../clients/ui/src/protocol/extensions.ts";
import type { IdleReconnectResult, InstallChooserSource, McpLoginResult, McpLoginState, PluginInstallChoice, PluginRecordState, PluginStateResult } from "../../clients/ui/src/protocol/bridge.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";

const none = new Set<string>();
const connection = { phase: "attached", sessionRows: [] as unknown[], ready: { home: "/home/person" } };

export interface Fake {
    states: Record<string, PluginStateResult | "pending" | "rejected">;
    // The names the host lists under Plugins.
    installed: string[];
    off?: string[];
    calls: unknown[][];
    // The names whose install record was asked for.
    reads: string[];
    hostDown?: boolean;
    // The servers with a stored sign-in, and how the next browser sign-in answers.
    signedIn?: string[];
    login?: Promise<McpLoginResult>;
    // What the check of a stored sign-in says; "ok" when unset.
    status?: McpLoginState["status"];
    reconnect: Promise<IdleReconnectResult>;
    removeWarning?: string;
    // What the install picker answers; a cancelled picker when unset.
    choice?: PluginInstallChoice;
    // The plugins the sign-in check names.
    needingSignIn?: string[];
    // "darwin" when unset.
    platform?: string;
    // Skill names by the host's scope for them.
    skills?: readonly { readonly name: string; readonly scope: "project" | "user" | "builtin" }[];
    folderMissing?: boolean;
    skillWarnings?: string[];
    extensions?: DesktopExtensionEntry[];
    // The parts an installed plugin holds, as the host counts them.
    contents?: Record<string, string>;
}

export const record = (extra: Partial<PluginRecordState> = {}): PluginStateResult => ({
    ok: true,
    record: { name: "gull", enabled: true, from_catalog: true, installed_path: "/plugins/gull", sign_in_servers: [], ...extra },
});

export const fake = (extra: Partial<Fake> = {}): Fake => ({
    states: { gull: { ok: true, record: null } },
    installed: [],
    calls: [],
    reads: [],
    reconnect: Promise.resolve({ ok: true } as IdleReconnectResult),
    ...extra,
});

export function bridgeFor(host: Fake) {
    return {
        platform: host.platform ?? "darwin",
        centerTabs: { max: 8, projectMax: 1 },
        loadLayout: async () => undefined,
        saveLayout: () => {},
        onEvent: () => () => {},
        readFolderCustomizations: async () => ({
            ok: true, agents: [], startsOn: "vera", warnings: [],
            skillWarnings: host.skillWarnings ?? [], folderMissing: host.folderMissing ?? false,
            skills: (host.skills ?? []).map(({ name }) => ({ name, description: `The ${name} skill`, manualOnly: false })),
            sources: [
                ...host.installed.map((name) => ({
                    id: `plugins:${name}`, category: "plugins", name, description: `The ${name} plugin`, scope: "user",
                    about: `The ${name} plugin`, path: `/plugins/${name}/plugin.json`, content: "{}", editable: false,
                    ...(host.contents?.[name] === undefined ? {} : { contents: host.contents[name] }),
                    ...(host.off?.includes(name) === true ? { status: "disabled" as const } : {}),
                })),
                ...(host.skills ?? []).map(({ name, scope }) => ({
                    id: `skills:${name}`, category: "skills", name, description: `The ${name} skill`, scope,
                    path: `/skills/${name}/SKILL.md`, content: "# Skill", editable: false,
                })),
            ],
        }),
        readExtensionCatalog: async () => ({ ok: true, themes: [] }),
        closeExtensionCatalog: () => {},
        cancelDesktopExtension: () => {},
        readExtensionFailures: async () => host.hostDown
            ? { ok: false, reason: "The host is not running." }
            : { ok: true, failures: [] },
        listDesktopExtensions: async () => ({ ok: true, extensions: host.extensions ?? [], themes: [], diagnostics: [], truncated: false }),
        removeDesktopExtension: async (id: string) => {
            host.calls.push(["removeDesktopExtension", id]);
            host.extensions = host.extensions?.filter((entry) => entry.id !== id);
            return { ok: true };
        },
        openSkillsFolder: async (scope: string, folder?: string) => {
            host.calls.push(["openSkillsFolder", scope, folder]);
            return true;
        },
        revealFolder: async (path: string) => { host.calls.push(["revealFolder", path]); },
        readPluginState: async (name: string) => {
            host.reads.push(name);
            const state = host.states[name];
            if (state === "pending") return new Promise<never>(() => {});
            if (state === "rejected") throw new Error("gone");
            return state ?? { ok: true, record: null };
        },
        // A signed-in server answers as connected, so nothing keeps polling after a test ends.
        readMcpLogin: async (server: string): Promise<McpLoginState> => host.signedIn?.includes(server) === true
            ? { signedIn: true, status: host.status ?? "ok" }
            : { signedIn: false },
        mcpLogin: async (server: string): Promise<McpLoginResult> => {
            host.calls.push(["mcpLogin", server]);
            const result = await (host.login ?? Promise.resolve({ ok: true } as McpLoginResult));
            if (result.ok) host.signedIn = [...(host.signedIn ?? []), server];
            return result;
        },
        previewPluginInstall: async () => ({
            ok: true,
            token: "token",
            preview: {
                name: "tern-pack", source_path: "/plugins/tern-pack", replaces: null, skills: [], agents: [],
                mcp: { servers: [{ name: "gull", transport: "http", url: "https://example.test/mcp", auth: "oauth" }], skipped: [], notes: [] },
                mcp_enabled: true, host_extension_id: null, desktop_extension_id: null,
                needs_host_restart: true, needs_desktop_restart: false, ignored: [], warnings: [],
            },
        }),
        installPlugin: async function () {
            host.installed = [...host.installed, "tern-pack"];
            const answer = await this.previewPluginInstall();
            return { ok: true, result: { preview: answer.preview } };
        },
        choosePluginToInstall: async (from: InstallChooserSource): Promise<PluginInstallChoice> => {
            host.calls.push(["choosePluginToInstall", from]);
            return host.choice ?? { kind: "cancelled" };
        },
        pluginsNeedingSignIn: async (): Promise<readonly string[]> => {
            host.calls.push(["pluginsNeedingSignIn"]);
            return host.needingSignIn ?? [];
        },
        mcpLoginCancel: () => { host.calls.push(["mcpLoginCancel"]); },
        mcpSignOut: async (server: string) => {
            host.calls.push(["mcpSignOut", server]);
            host.signedIn = host.signedIn?.filter((entry) => entry !== server);
            return { ok: true, revoked: true };
        },
        setPluginEnabled: async (name: string, enabled: boolean) => {
            host.calls.push(["setPluginEnabled", name, enabled]);
            return { ok: true };
        },
        loadPins: async () => ({ sessions: [], projects: [], pages: [] }),
        removePlugin: async (name: string) => {
            host.calls.push(["removePlugin", name]);
            host.installed = host.installed.filter((entry) => entry !== name);
            host.states[name] = { ok: true, record: null };
            return { ok: true, ...(host.removeWarning === undefined ? {} : { warning: host.removeWarning }) };
        },
        reconnectWhenIdle: (...args: unknown[]) => {
            host.calls.push(["reconnectWhenIdle", ...args]);
            return host.reconnect;
        },
    };
}

function Route() {
    const { route } = useRouter();
    return route.kind === "plugin" ? <PluginDetailPage id={route.id} /> : <PluginsPage />;
}

interface ShellProps {
    readonly children?: React.ReactNode;
    readonly phase?: string;
    // The session folders the window knows.
    readonly folders?: readonly string[];
}

export function Shell({ children = <Route />, phase = "attached", folders = [] }: ShellProps) {
    const sessionRows = folders.map((workspace) => ({ workspace, chat: false, updatedAt: 1 }));
    const controller = useLayout(none);
    const { loaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands } = controller;
    if (!loaded) return null;
    return <RouterProvider commands={commands} loaded={loaded} workbench={workbench} restoredSessionId={restoredSessionId}
        dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
        <WorkbenchContext.Provider value={{ layout, dispatch, run, hidden: none, openMenu: () => {} }}>
            <ViewEnvContext.Provider value={{ connection: { ...connection, phase, sessionRows } } as unknown as ViewEnvironment}>
                {children}
            </ViewEnvContext.Provider>
        </WorkbenchContext.Provider>
    </RouterProvider>;
}

// Lets a test change what is mounted without remounting it.
let change!: (value: boolean) => void;
export function Switch({ show }: { readonly show: (on: boolean) => React.ReactNode }) {
    const [on, setOn] = useState(false);
    change = setOn;
    return show(on);
}
export const flip = async () => {
    await act(async () => { change(true); });
    await settle();
};

export async function render(node: React.ReactNode, host: Fake | undefined, run: (body: HTMLElement) => Promise<void>) {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        CustomEvent: window.CustomEvent, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    if (host !== undefined) Object.defineProperty(window, "veraDesktop", { value: bridgeFor(host) });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    let root: Root | undefined;
    try {
        root = createRoot(container as unknown as HTMLElement);
        await act(async () => { root!.render(node); });
        await settle();
        await run(window.document.body as unknown as HTMLElement);
    } finally {
        await act(async () => { root?.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

export const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
export const click = async (element: Element | null | undefined) => {
    expect(element).toBeTruthy();
    await act(async () => { (element as HTMLElement).click(); });
    await settle();
};
export const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button, [role=menuitem]")].find((entry) => entry.textContent?.trim() === label);
export const text = (root: Element | null) => root?.textContent ?? "";
// A menu item's text is its label followed by its second line, if it has one.
export const menuItem = (root: ParentNode, label: string) =>
    [...root.querySelectorAll("[role=menuitem]")].find((entry) => entry.textContent?.startsWith(label));
export const row = (root: ParentNode, name: string) => root.querySelector(`.plugin-row[data-name="${name}"]`);
export const openRow = async (body: HTMLElement, name: string) => click(row(body, name)?.querySelector(".plugin-row-main"));
export const openDetail = async (body: HTMLElement) => openRow(body, "gull");
export const openTab = async (body: HTMLElement, tab: "plugins" | "skills") => click(body.querySelector(`[role=tab][data-tab="${tab}"]`));
export const backToPlugins = async (body: HTMLElement) => click(body.querySelector("[data-plugin-breadcrumb]"));
export const toasts = () => currentToasts().map((toast) => toast.text);
export const clearToasts = () => { for (const toast of currentToasts()) dismissToast(toast.id); };

import { expect } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { useLayout } from "../../clients/ui/src/layout/useLayout.ts";
import { PluginDetailPage } from "../../clients/ui/src/pages/PluginDetailPage.tsx";
import { PluginsPage } from "../../clients/ui/src/pages/PluginsPage.tsx";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import type { IdleReconnectResult, InstallChooserSource, McpLoginResult, McpLoginState, PluginInstallChoice, PluginRecordState, PluginStateResult } from "../../clients/ui/src/protocol/bridge.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";

const none = new Set<string>();
const connection = { phase: "attached", sessionRows: [], ready: { home: "/home/person" } };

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
        centerTabs: { max: 8, projectMax: 1 },
        loadLayout: async () => undefined,
        saveLayout: () => {},
        onEvent: () => () => {},
        readFolderCustomizations: async () => ({
            ok: true, skills: [], agents: [], startsOn: "vera", warnings: [], skillWarnings: [], folderMissing: false,
            sources: host.installed.map((name) => ({
                id: `plugins:${name}`, category: "plugins", name, description: `The ${name} plugin`, scope: "user",
                path: `/plugins/${name}/plugin.json`, content: "{}", editable: false,
                ...(host.off?.includes(name) === true ? { status: "disabled" as const } : {}),
            })),
        }),
        readExtensionCatalog: async () => ({ ok: true, themes: [] }),
        closeExtensionCatalog: () => {},
        cancelDesktopExtension: () => {},
        readExtensionFailures: async () => host.hostDown
            ? { ok: false, reason: "The host is not running." }
            : { ok: true, failures: [] },
        listDesktopExtensions: async () => ({ ok: true, extensions: [], themes: [], diagnostics: [], truncated: false }),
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

export function Shell({ children = <Route />, phase = "attached" }: { readonly children?: React.ReactNode; readonly phase?: string }) {
    const controller = useLayout(none);
    const { loaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands } = controller;
    if (!loaded) return null;
    return <RouterProvider commands={commands} loaded={loaded} workbench={workbench} restoredSessionId={restoredSessionId}
        dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
        <WorkbenchContext.Provider value={{ layout, dispatch, run, hidden: none, openMenu: () => {} }}>
            <ViewEnvContext.Provider value={{ connection: { ...connection, phase } } as unknown as ViewEnvironment}>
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
export const openDiscover = async (body: HTMLElement) => click(button(body, "Discover"));
export const openPlugins = async (body: HTMLElement) => {
    await click(button(body, "Yours"));
    await click(body.querySelector('.plugins-kinds [data-kind="plugins"]'));
};
export const openDetail = async (body: HTMLElement) => {
    await openDiscover(body);
    await click(body.querySelector('[data-plugin-listing="gull"] .plugin-row-main'));
};
export const backToPlugins = async (body: HTMLElement) => click(body.querySelector("[data-plugin-breadcrumb]"));

import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import gullListing from "../fixtures/gull-plugin/listing.json";
import { useLayout } from "../../clients/ui/src/layout/useLayout.ts";
import { currentToasts, dismissToast } from "../../clients/ui/src/overlays/toasts.ts";
import { PluginDetailPage } from "../../clients/ui/src/pages/PluginDetailPage.tsx";
import { PluginsPage } from "../../clients/ui/src/pages/PluginsPage.tsx";
import { setPluginListings, type PluginListing } from "../../clients/ui/src/plugins/catalog.ts";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import { PluginInstallPreview } from "../../clients/ui/src/plugins/PluginInstallPreview.tsx";
import type { IdleReconnectResult, PluginRecordState, PluginStateResult } from "../../clients/ui/src/protocol/bridge.ts";
import type { PluginInstallPreview as Preview } from "../../clients/ui/src/protocol/plugin-install.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";

const gull = gullListing as PluginListing;
beforeEach(() => setPluginListings([gull]));
afterEach(() => setPluginListings());

const none = new Set<string>();
const connection = { phase: "attached", sessionRows: [], ready: { home: "/home/person" } };

interface Fake {
    states: Record<string, PluginStateResult | "pending" | "rejected">;
    // The names the host lists under Plugins.
    installed: string[];
    calls: unknown[][];
    // The names whose install record was asked for.
    reads: string[];
    hostDown?: boolean;
    reconnect: Promise<IdleReconnectResult>;
    removeWarning?: string;
}

const record = (extra: Partial<PluginRecordState> = {}): PluginStateResult => ({
    ok: true,
    record: { name: "gull", enabled: true, from_catalog: true, installed_path: "/plugins/gull", ...extra },
});

const fake = (extra: Partial<Fake> = {}): Fake => ({
    states: { gull: { ok: true, record: null } },
    installed: [],
    calls: [],
    reads: [],
    reconnect: Promise.resolve({ ok: true } as IdleReconnectResult),
    ...extra,
});

function bridgeFor(host: Fake) {
    return {
        centerTabs: { max: 8, projectMax: 1 },
        loadLayout: async () => undefined,
        saveLayout: () => {},
        onEvent: () => () => {},
        readFolderCustomizations: async () => ({
            ok: true, skills: [], agents: [], startsOn: "vera", warnings: [],
            sources: host.installed.map((name) => ({
                id: `plugins:${name}`, category: "plugins", name, description: `The ${name} plugin`, scope: "user",
                path: `/plugins/${name}/plugin.json`, content: "{}", editable: false,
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
            return state;
        },
        readMcpLogin: async () => ({ signedIn: false }),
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

function Shell({ children = <Route />, phase = "attached" }: { readonly children?: React.ReactNode; readonly phase?: string }) {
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
function Switch({ show }: { readonly show: (on: boolean) => React.ReactNode }) {
    const [on, setOn] = useState(false);
    change = setOn;
    return show(on);
}
const flip = async () => {
    await act(async () => { change(true); });
    await settle();
};

async function render(node: React.ReactNode, host: Fake | undefined, run: (body: HTMLElement) => Promise<void>) {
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

const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const click = async (element: Element | null | undefined) => {
    expect(element).toBeTruthy();
    await act(async () => { (element as HTMLElement).click(); });
    await settle();
};
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button, [role=menuitem]")].find((entry) => entry.textContent?.trim() === label);
const text = (root: Element | null) => root?.textContent ?? "";
const openDiscover = async (body: HTMLElement) => click(button(body, "Discover"));
const openPlugins = async (body: HTMLElement) => {
    await click(button(body, "Yours"));
    await click(body.querySelector('.plugins-kinds [data-kind="plugins"]'));
};
const openDetail = async (body: HTMLElement) => {
    await openDiscover(body);
    await click(body.querySelector('[data-plugin-listing="gull"] .plugin-row-main'));
};
const backToPlugins = async (body: HTMLElement) => click(body.querySelector("[data-plugin-breadcrumb]"));

test("@core Discover lists Gull above themes, with an install action that opens nothing by itself", async () => {
    await render(<Shell />, fake(), async (body) => {
        await openDiscover(body);
        const row = body.querySelector('[data-section="catalog"] [data-plugin-listing="gull"]');
        expect(text(row)).toContain("Gull");
        expect(row?.querySelector("[data-plugin-row-install]")?.hasAttribute("disabled")).toBe(false);
        await click(row?.querySelector(".plugin-row-main"));
        expect(text(body.querySelector("h1"))).toBe("Gull");
        await backToPlugins(body);
        expect(button(body, "Discover")?.getAttribute("aria-pressed")).toBe("true");
    });
});

test("@core an installed catalog plugin says Installed and opens its page from Yours", async () => {
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    await render(<Shell />, host, async (body) => {
        await openDiscover(body);
        expect(text(body.querySelector('[data-plugin-listing="gull"]'))).toContain("Installed");
        expect(body.querySelector("[data-plugin-row-install]")).toBeNull();
        await openPlugins(body);
        const row = body.querySelector('.plugin-row[data-name="gull"]');
        expect(text(row)).toContain("Vera");
        await click(row?.querySelector(".plugin-row-main"));
        expect(body.querySelector("[data-plugin-breadcrumb]")).not.toBeNull();
        await backToPlugins(body);
        expect(body.querySelector('.plugins-kinds [data-kind="plugins"]')?.getAttribute("aria-pressed")).toBe("true");
    });
});

test("@core a same-named or folder plugin opens the sheet, is not published by Vera and is called different", async () => {
    const host = fake({ states: { gull: record({ from_catalog: false }) }, installed: ["gull", "tern-pack"] });
    await render(<Shell />, host, async (body) => {
        await openPlugins(body);
        for (const name of ["gull", "tern-pack"]) {
            const row = body.querySelector(`.plugin-row[data-name="${name}"]`);
            expect(text(row?.querySelector(".plugin-row-meta") ?? null)).not.toContain("Vera");
        }
        await click(body.querySelector('.plugin-row[data-name="gull"] .plugin-row-main'));
        expect(body.querySelector('[data-overlay="plugin-detail"]')).not.toBeNull();
        expect(body.querySelector("[data-plugin-breadcrumb]")).toBeNull();
    });
    await render(<Shell />, host, async (body) => {
        await openDetail(body);
        expect(text(body.querySelector('[data-plugin-status="other"]'))).toContain("A different plugin named gull is installed.");
        expect(body.querySelector("[data-plugin-sign-in]")).toBeNull();
        expect(body.querySelector("[data-plugin-detail-menu]")).toBeNull();
        expect(body.querySelector("[data-plugin-detail-install]")?.hasAttribute("disabled")).toBe(true);
        await backToPlugins(body);
    });
});

test("@core with nothing listed, Discover has no plugin section and reads no install record", async () => {
    setPluginListings();
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    await render(<Shell />, host, async (body) => {
        await openDiscover(body);
        expect(body.querySelector('[data-section="catalog"]')).toBeNull();
        expect([...body.querySelectorAll("h2")].map((heading) => heading.textContent)).not.toContain("Plugins");
        await openPlugins(body);
        expect(text(body.querySelector('.plugin-row[data-name="gull"] .plugin-row-meta'))).not.toContain("Vera");
        await click(body.querySelector('.plugin-row[data-name="gull"] .plugin-row-main'));
        const sheet = body.querySelector('[data-overlay="plugin-detail"]');
        expect(sheet?.querySelector("[data-plugin-toggle]")).not.toBeNull();
        expect(sheet?.querySelector("[data-plugin-remove]")).not.toBeNull();
        expect(host.reads).toEqual([]);
    });
});

test("@core with nothing listed, the Gull plugin route is not found", async () => {
    setPluginListings();
    const host = fake();
    await render(<Shell><PluginDetailPage id="gull" /></Shell>, host, async (body) => {
        expect(text(body.querySelector("h1"))).toBe("Plugin not found");
        expect(host.reads).toEqual([]);
    });
});

test("@core Discover calls a same-named plugin different in a few words", async () => {
    await render(<Shell />, fake({ states: { gull: record({ from_catalog: false }) } }), async (body) => {
        await openDiscover(body);
        expect(text(body.querySelector('[data-plugin-listing="gull"] .plugin-listing-status'))).toBe("Different plugin installed");
    });
});

test("@core a change in one tab reaches the other tab and drops its old report", async () => {
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    const tabs = <Shell><PluginsPage /><PluginDetailPage id="gull" /></Shell>;
    await render(tabs, host, async (body) => {
        const list = () => body.querySelector(".plugins-page")!;
        const detail = () => body.querySelector(".plugin-detail-page")!;
        await openPlugins(body);
        await click(list().querySelector('.plugin-row[data-name="gull"] .plugin-row-more'));
        await click(button(body, "Turn off"));
        expect(text(list().querySelector("[data-plugin-install-report]"))).toBe("Gull is off. Vera reconnected.");

        await click(detail().querySelector("[data-plugin-detail-menu]"));
        await click(button(body, "Remove"));
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(list().querySelector("[data-plugin-install-report]")).toBeNull();
        expect(list().querySelector('.plugin-row[data-name="gull"]')).toBeNull();
        await openDiscover(body);
        expect(list().querySelector("[data-plugin-row-install]")).not.toBeNull();
        expect(text(detail().querySelector('[role="status"]'))).toBe("Gull is removed. Vera reconnected.");
    });
});

test("@core install records are read only for Discover or a listed catalog plugin", async () => {
    const host = fake({ installed: ["tern-pack"] });
    await render(<Shell />, host, async (body) => {
        expect(host.reads).toEqual([]);
        await openPlugins(body);
        expect(host.reads).toEqual([]);
        await openDiscover(body);
        expect(host.reads).toEqual(["gull"]);
    });
});

test("@core a host that restarted but did not come up is not called still connected", async () => {
    const host = fake({ states: { gull: record() } });
    host.reconnect = Promise.resolve({ ok: false, restarted: true, reason: "Vera did not start again in time." });
    await render(<Shell />, host, async (body) => {
        await removeFromDetail(body);
        expect(text(body.querySelector('.plugin-detail-page [role="status"]')))
            .toBe("Gull is removed. Vera did not start again in time. Use Reconnect host (Ctrl+P).");
        await backToPlugins(body);
    });
});

test("@core extension failures are read again when the connection attaches", async () => {
    const host = fake({ hostDown: true });
    let attach!: (attached: boolean) => void;
    function Stage() {
        const [attached, setAttached] = useState(true);
        attach = setAttached;
        return <Shell phase={attached ? "attached" : "connecting"} />;
    }
    const connect = async (attached: boolean) => {
        await act(async () => { attach(attached); });
        await settle();
    };
    await render(<Stage />, host, async (body) => {
        await openPlugins(body);
        expect(text(body)).toContain("The host is not running.");
        await connect(false);
        host.hostDown = false;
        await connect(true);
        expect(text(body)).not.toContain("The host is not running.");
    });
});

test("@core a reconnect that ends while the page's tab is hidden is also a toast", async () => {
    let finish!: (result: IdleReconnectResult) => void;
    const host = fake({ states: { gull: record() } });
    host.reconnect = new Promise((resolve) => { finish = resolve; });
    const stage = <Switch show={(hidden) => <Shell><PluginDetailPage id="gull" visible={!hidden} /></Shell>} />;
    await render(stage, host, async (body) => {
        await click(body.querySelector("[data-plugin-detail-menu]"));
        await click(button(body, "Remove"));
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        await flip();
        await act(async () => { finish({ ok: true }); });
        await settle();
        expect(currentToasts().map((toast) => toast.text)).toEqual(["Gull is removed. Vera reconnected."]);
        expect(text(body.querySelector('.plugin-detail-page [role="status"]'))).toBe("Gull is removed. Vera reconnected.");
        for (const toast of currentToasts()) dismissToast(toast.id);
    });
});

test("@core an installed plugin's row menu turns it off and removes it after asking, waiting for running turns", async () => {
    let finish!: (result: IdleReconnectResult) => void;
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    host.reconnect = new Promise((resolve) => { finish = resolve; });
    await render(<Shell />, host, async (body) => {
        const report = () => text(body.querySelector("[data-plugin-install-report]"));
        const menu = async () => click(body.querySelector('.plugin-row[data-name="gull"] .plugin-row-more'));
        await openPlugins(body);
        await menu();
        await click(button(body, "Turn off"));
        expect(host.calls).toEqual([["setPluginEnabled", "gull", false], ["reconnectWhenIdle"]]);
        expect(report()).toBe("Gull is off. Vera reconnects when its running turns end.");

        host.calls.length = 0;
        await menu();
        await click(button(body, "Remove"));
        expect(host.calls).toEqual([]);
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(host.calls).toEqual([["removePlugin", "gull"], ["reconnectWhenIdle"]]);
        expect(report()).toBe("Gull is removed. Vera reconnects when its running turns end.");

        await act(async () => { finish({ ok: true }); });
        await settle();
        expect(report()).toBe("Gull is removed. Vera reconnected.");
    });
});

test("@core a reconnect that fails says Vera is still connected, why, and how to reconnect", async () => {
    const host = fake({ states: { gull: record() } });
    host.reconnect = Promise.resolve({ ok: false, restarted: false, reason: "the old host is still connected." });
    await render(<Shell />, host, async (body) => {
        await openDetail(body);
        await click(body.querySelector("[data-plugin-detail-menu]"));
        await click(button(body, "Remove"));
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(text(body.querySelector('.plugin-detail-page [role="status"]')))
            .toBe("Gull is removed. Vera is still connected: the old host is still connected. Use Reconnect host (Ctrl+P).");
        await backToPlugins(body);
    });
});

const removeFromDetail = async (body: HTMLElement) => {
    await openDetail(body);
    await click(body.querySelector("[data-plugin-detail-menu]"));
    await click(button(body, "Remove"));
    await click(body.querySelector("[data-plugin-remove-confirm]"));
};
const WARNING = "Gull could not confirm the sign-in was revoked.";

test("@core a removal warning stays in the waiting and final messages and marks the result", async () => {
    let finish!: (result: IdleReconnectResult) => void;
    const host = fake({ states: { gull: record() }, removeWarning: WARNING });
    host.reconnect = new Promise((resolve) => { finish = resolve; });
    await render(<Shell />, host, async (body) => {
        const status = () => body.querySelector('.plugin-detail-page [role="status"]');
        await removeFromDetail(body);
        expect(text(status())).toBe(`Gull is removed. ${WARNING} Vera reconnects when its running turns end.`);
        await act(async () => { finish({ ok: true }); });
        await settle();
        expect(text(status())).toBe(`Gull is removed. ${WARNING} Vera reconnected.`);
        expect(status()?.getAttribute("data-tone")).toBe("danger");
        expect(currentToasts()).toEqual([]);
        await backToPlugins(body);
    });
});

test("@core a reconnect that ends after the page is left is announced as a toast", async () => {
    for (const [removeWarning, tone] of [[undefined, "success"], [WARNING, "warning"]] as const) {
        let finish!: (result: IdleReconnectResult) => void;
        const host = fake({ states: { gull: record() }, removeWarning });
        host.reconnect = new Promise((resolve) => { finish = resolve; });
        await render(<Shell />, host, async (body) => {
            await removeFromDetail(body);
            await backToPlugins(body);
            expect(currentToasts()).toEqual([]);
            await act(async () => { finish({ ok: true }); });
            await settle();
            const said = removeWarning === undefined ? "Gull is removed." : `Gull is removed. ${WARNING}`;
            expect(currentToasts().map((toast) => [toast.text, toast.tone])).toEqual([[`${said} Vera reconnected.`, tone]]);
            for (const toast of currentToasts()) dismissToast(toast.id);
        });
    }
});

test("@core the plugin sheet turns a package off and removes it after asking", async () => {
    const host = fake({ installed: ["tern-pack"], states: { gull: { ok: true, record: null } } });
    await render(<Shell />, host, async (body) => {
        const openSheet = async () => {
            await click(body.querySelector('.plugin-row[data-name="tern-pack"] .plugin-row-main'));
            return body.querySelector('[data-overlay="plugin-detail"]')!;
        };
        await openPlugins(body);
        const sheet = await openSheet();
        expect(text(sheet)).not.toContain("vera plugin");
        await click(sheet.querySelector("[data-plugin-toggle]"));
        expect(host.calls).toEqual([["setPluginEnabled", "tern-pack", false], ["reconnectWhenIdle"]]);
        expect(body.querySelector('[data-overlay="plugin-detail"]')).toBeNull();

        host.calls.length = 0;
        await click((await openSheet()).querySelector("[data-plugin-remove]"));
        expect(host.calls).toEqual([]);
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(host.calls).toEqual([["removePlugin", "tern-pack"], ["reconnectWhenIdle"]]);
    });
});

test("@core an unread, unreadable or unreachable install state is never shown as not installed", async () => {
    await render(<Shell />, fake({ states: { gull: "pending" } }), async (body) => {
        await openDetail(body);
        const install = body.querySelector("[data-plugin-detail-install]");
        expect(text(install).trim()).toBe("Checking…");
        expect(install?.hasAttribute("disabled")).toBe(true);
        await backToPlugins(body);
        expect(body.querySelector("[data-plugin-row-install]")?.hasAttribute("disabled")).toBe(true);
    });
    const host = fake({ states: { gull: "rejected" } });
    await render(<Shell />, host, async (body) => {
        await openDetail(body);
        expect(body.querySelector("[data-plugin-detail-install]")).toBeNull();
        expect(text(body.querySelector('[data-plugin-status="failed"]'))).toContain("could not check");
        host.states.gull = record();
        await click(body.querySelector("[data-plugin-state-retry]"));
        expect(text(body.querySelector("[data-plugin-detail-install]")).trim()).toBe("Installed");
        await backToPlugins(body);
    });
    await render(<Shell />, undefined, async (body) => {
        await openDiscover(body);
        expect(text(body.querySelector('[data-plugin-listing="gull"]'))).toContain("Available in the desktop app");
        expect(body.querySelector("[data-plugin-row-install]")).toBeNull();
        await click(body.querySelector('[data-plugin-listing="gull"] .plugin-row-main'));
        expect(body.querySelector("[data-plugin-detail-install]")).toBeNull();
        expect(text(body.querySelector('[data-plugin-status="unavailable"]'))).toContain("available in the Vera desktop app");
        await backToPlugins(body);
    });
});

const installPreview = (preview: Preview, listing?: PluginListing) =>
    <PluginInstallPreview preview={preview} listing={listing} signIn={true} busy={false} onCancel={() => {}} onInstall={() => {}} />;

test("@core the install preview names each server's URL, and sign-in hosts and scopes", async () => {
    const preview: Preview = {
        name: "gull", source_path: "/plugins/gull", replaces: null, skills: [], agents: [],
        mcp: {
            servers: [
                { name: "gull", transport: "http", auth: "oauth", url: "https://mcp.gull.example.test/mcp", sign_in: { hosts: ["gull.example.test"], scopes: ["notes:write", "notes:read"] } },
                { name: "plain", transport: "http", auth: null, url: "https://example.test/mcp" },
            ],
            skipped: [], notes: [],
        },
        mcp_enabled: true, host_extension_id: null, desktop_extension_id: null,
        needs_host_restart: true, needs_desktop_restart: false, ignored: [], warnings: [],
    };
    await render(installPreview(preview), undefined, async (body) => {
        expect(text(body.querySelector(".session-sheet-title"))).toBe("Install gull");
        expect(text(body.querySelector(".plugin-facts"))).toContain("/plugins/gull");
        const [signsIn, plain] = [...body.querySelectorAll(".plugin-server")];
        expect(text(signsIn!)).toContain("https://mcp.gull.example.test/mcp");
        expect(text(signsIn!)).toContain("Signs in at gull.example.test");
        expect(text(signsIn!)).toContain("Scopes: notes:write, notes:read");
        expect(text(plain!)).toContain("https://example.test/mcp");
        expect(text(plain!)).not.toContain("Signs in");
    });
    await render(installPreview(preview, gull), undefined, async (body) => {
        expect(text(body.querySelector(".session-sheet-title"))).toBe("Install Gull");
        expect(text(body.querySelector(".plugin-facts"))).not.toContain("Folder");
        expect(text(body.querySelector(".plugin-facts"))).not.toContain("/plugins/gull");
    });
});

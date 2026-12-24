import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";

import gullListing from "../fixtures/gull-plugin/listing.json";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import { PluginDetailPage } from "../../clients/ui/src/pages/PluginDetailPage.tsx";
import { PluginsPage } from "../../clients/ui/src/pages/PluginsPage.tsx";
import { setPluginListings, type PluginListing } from "../../clients/ui/src/plugins/catalog.ts";
import { PluginInstallPreview } from "../../clients/ui/src/plugins/PluginInstallPreview.tsx";
import type { IdleReconnectResult } from "../../clients/ui/src/protocol/bridge.ts";
import type { PluginInstallPreview as Preview } from "../../clients/ui/src/protocol/plugin-install.ts";
import { record, fake, Shell, Switch, flip, render, settle, click, button, text, openRow, openDetail, backToPlugins, menuItem, row, toasts, clearToasts } from "./plugin-harness.tsx";

const gull = gullListing as PluginListing;
beforeEach(() => setPluginListings([gull]));
afterEach(() => {
    setPluginListings();
    clearToasts();
});

test("@core Add to Vera lists Gull, with an add button and a row that opens its page", async () => {
    await render(<Shell />, fake(), async (body) => {
        const offer = body.querySelector('[data-section="add"] .plugin-row[data-name="gull"]')!;
        expect(text(offer)).toContain("Gull");
        expect(offer.querySelector('[aria-label="Add Gull"]')?.hasAttribute("disabled")).toBe(false);
        await openDetail(body);
        expect(text(body.querySelector("h1"))).toBe("Gull");
        await backToPlugins(body);
        expect(row(body, "gull")).not.toBeNull();
    });
});

test("@core an installed catalog plugin opens its page from its row and is not offered again", async () => {
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    await render(<Shell />, host, async (body) => {
        expect(body.querySelector('[data-section="add"]')).toBeNull();
        await openDetail(body);
        expect(body.querySelector("[data-plugin-breadcrumb]")).not.toBeNull();
        await backToPlugins(body);
        expect(row(body, "gull")).not.toBeNull();
    });
});

test("@core a same-named or folder plugin opens the sheet and is called different", async () => {
    const host = fake({ states: { gull: record({ from_catalog: false }) }, installed: ["gull", "tern-pack"] });
    await render(<Shell />, host, async (body) => {
        await openRow(body, "gull");
        expect(body.querySelector('[data-overlay="plugin-detail"]')).not.toBeNull();
        expect(body.querySelector("[data-plugin-breadcrumb]")).toBeNull();
    });
    await render(<Shell><PluginDetailPage id="gull" /></Shell>, host, async (body) => {
        expect(text(body.querySelector('[data-plugin-status="other"]'))).toContain("A different plugin named Gull is installed.");
        expect(body.querySelector("[data-plugin-sign-in]")).toBeNull();
        expect(body.querySelector("[data-plugin-detail-menu]")).toBeNull();
        expect(body.querySelector("[data-plugin-detail-install]")?.hasAttribute("disabled")).toBe(true);
    });
});

test("@core with nothing listed, nothing is offered and no install record is read for the list", async () => {
    setPluginListings();
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    await render(<Shell />, host, async (body) => {
        expect(body.querySelector('[data-section="add"]')).toBeNull();
        expect(host.reads).toEqual([]);
        await openRow(body, "gull");
        const sheet = body.querySelector('[data-overlay="plugin-detail"]');
        expect(sheet?.querySelector("[data-plugin-toggle]")).not.toBeNull();
        expect(sheet?.querySelector("[data-plugin-remove]")).not.toBeNull();
        // The sheet reads the record to offer the package's sign-ins.
        expect(host.reads).toEqual(["gull"]);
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


test("@core a change on the detail page reaches the list, and the list's reaches the detail page", async () => {
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    const tabs = <Shell><PluginsPage /><PluginDetailPage id="gull" /></Shell>;
    await render(tabs, host, async (body) => {
        const list = () => body.querySelector(".plugins-page")!;
        const detail = () => body.querySelector(".plugin-detail-page")!;
        await click(row(list(), "gull")?.querySelector(".plugin-row-more"));
        await click(menuItem(body, "Turn off"));
        expect(toasts().at(-1)).toBe("Gull is off. Vera reconnected.");

        await click(detail().querySelector("[data-plugin-detail-menu]"));
        await click(button(body, "Remove"));
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(list().querySelector('[data-section="yours"]')).toBeNull();
        expect(list().querySelector('[aria-label="Add Gull"]')).not.toBeNull();
        expect(text(detail().querySelector('[role="status"]'))).toBe("Gull is removed. Vera reconnected.");
    });
});

test("@core the list reads install records only for installed catalog plugins", async () => {
    const host = fake({ installed: ["tern-pack"] });
    await render(<Shell />, host, async () => {
        expect(host.reads).toEqual([]);
    });
    const installed = fake({ installed: ["gull"], states: { gull: record() } });
    await render(<Shell />, installed, async () => {
        expect([...new Set(installed.reads)]).toEqual(["gull"]);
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
    });
});

test("@core an installed plugin's row menu turns it off and removes it after asking, waiting for running turns", async () => {
    let finish!: (result: IdleReconnectResult) => void;
    const host = fake({ states: { gull: record() }, installed: ["gull"] });
    host.reconnect = new Promise((resolve) => { finish = resolve; });
    await render(<Shell />, host, async (body) => {
        const menu = async () => click(row(body, "gull")?.querySelector(".plugin-row-more"));
        await menu();
        await click(menuItem(body, "Turn off"));
        expect(host.calls).toContainEqual(["setPluginEnabled", "gull", false]);
        expect(toasts().at(-1)).toBe("Gull is off. Vera reconnects when its running turns end.");

        host.calls.length = 0;
        await menu();
        await click(menuItem(body, "Remove"));
        expect(host.calls).toEqual([]);
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(host.calls).toContainEqual(["removePlugin", "gull"]);
        expect(toasts().at(-1)).toBe("Gull is removed. Vera reconnects when its running turns end.");

        await act(async () => { finish({ ok: true }); });
        await settle();
        expect(toasts().at(-1)).toBe("Gull is removed. Vera reconnected.");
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
            clearToasts();
        });
    }
});

test("@core the plugin sheet turns a package off and removes it after asking", async () => {
    const host = fake({ installed: ["tern-pack"], states: { gull: { ok: true, record: null } } });
    await render(<Shell />, host, async (body) => {
        const openSheet = async () => {
            await openRow(body, "tern-pack");
            return body.querySelector('[data-overlay="plugin-detail"]')!;
        };
        const sheet = await openSheet();
        expect(text(sheet)).not.toContain("vera plugin");
        await click(sheet.querySelector("[data-plugin-toggle]"));
        expect(host.calls).toContainEqual(["setPluginEnabled", "tern-pack", false]);
        expect(body.querySelector('[data-overlay="plugin-detail"]')).toBeNull();

        host.calls.length = 0;
        await click((await openSheet()).querySelector("[data-plugin-remove]"));
        expect(host.calls).toEqual([]);
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(host.calls).toContainEqual(["removePlugin", "tern-pack"]);
    });
});

test("@core an unread, unreadable or unreachable install state is never shown as not installed", async () => {
    await render(<Shell />, fake({ states: { gull: "pending" } }), async (body) => {
        await openDetail(body);
        const install = body.querySelector("[data-plugin-detail-install]");
        expect(text(install).trim()).toBe("Checking…");
        expect(install?.hasAttribute("disabled")).toBe(true);
        await backToPlugins(body);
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
    await render(<Shell><PluginDetailPage id="gull" /></Shell>, undefined, async (body) => {
        expect(body.querySelector("[data-plugin-detail-install]")).toBeNull();
        expect(text(body.querySelector('[data-plugin-status="unavailable"]'))).toContain("available in the Vera desktop app");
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
        expect(text(body.querySelector(".session-sheet-title"))).toBe("Install Gull");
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

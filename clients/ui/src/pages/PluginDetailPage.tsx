import { useEffect, useState, type ReactNode } from "react";

import {
    ArrowRightIcon,
    BlocksIcon,
    ChevronRightIcon,
    GlobeIcon,
    MoreIcon,
    PlusIcon,
} from "../components/Icons.tsx";
import type { MenuEntry } from "../commands/menus.ts";
import { requestNewChatPrefill } from "../composer/newChatPrefill.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";
import { PluginInstallPreview, PluginInstallRefusal, pluginRestartNotes } from "../plugins/PluginInstallPreview.tsx";
import {
    catalogListing,
    listingNeedsSignIn,
    listingSkills,
    type PluginListing,
} from "../plugins/catalog.ts";
import { seeMoreLabel } from "../plugins/items.ts";
import { SlackBotSection } from "../plugins/SlackBotSetup.tsx";
import type {
    DesktopBridge,
    McpLoginState,
    PluginInstallPreviewResult,
    PluginRecordState,
} from "../protocol/bridge.ts";
import type { PluginInstallPreview as PreviewData } from "../protocol/plugin-install.ts";
import { showToast } from "../overlays/toasts.ts";
import { useRouter } from "./router.tsx";

type Preview = Extract<PluginInstallPreviewResult, { ok: true }>;
type Report = { readonly ok: boolean; readonly message: string };

/**
 * Waits for the sign-in check to name a state. The host restarts in the
 * background, so the first probes can still see the old answer.
 */
async function waitForConnection(
    bridge: DesktopBridge,
    server: string,
): Promise<McpLoginState | undefined> {
    const deadline = Date.now() + 10_000;
    let last: McpLoginState | undefined;
    while (Date.now() < deadline) {
        last = await bridge.readMcpLogin(server).catch(() => undefined);
        if (
            last?.status === "ok"
            || last?.status === "expired"
            || last?.status === "unreachable"
            || last?.status === "renewing"
        ) {
            return last;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return last;
}

function desktopBridge(): DesktopBridge | undefined {
    return typeof window === "undefined" ? undefined : window.veraDesktop;
}

function Section({ title, count, children }: { readonly title: string; readonly count?: number; readonly children: ReactNode }) {
    return (
        <section className="plugin-detail-section">
            <div className="plugin-detail-section-head">
                <h2>{title}</h2>
                {count === undefined ? null : <span className="plugin-detail-count">{count}</span>}
            </div>
            {children}
        </section>
    );
}

function loginStatusText(name: string, login: McpLoginState | undefined): string {
    if (login === undefined) return `Checking ${name}...`;
    if (!login.signedIn) {
        return login.status === "expired"
            ? `${name} sign-in expired. Sign in again.`
            : `${name} is not signed in.`;
    }
    switch (login.status) {
        case "renewing":
            return `${name} sign-in has expired. Vera renews it the next time it uses ${name}.`;
        case "expired":
            return `${name} rejected the saved sign-in. Sign in again.`;
        case "unreachable":
            return `${name} is signed in, but ${name} could not be reached.`;
        default:
            return `${name} is connected.`;
    }
}

function Row({ name, description, muted }: { readonly name: string; readonly description: string; readonly muted?: boolean }) {
    return (
        <div className="plugin-detail-row" data-muted={muted}>
            <span className="catalog-tile"><BlocksIcon /></span>
            <span className="plugin-detail-row-body">
                <strong>{name}</strong>
                <span>{description}</span>
            </span>
        </div>
    );
}

function linkEntries(listing: PluginListing): readonly (readonly [string, string])[] {
    const entries: readonly (readonly [string, string | undefined])[] = [
        ["Website", listing.links.website],
        ["Privacy Policy", listing.links.privacy],
        ["Terms of Service", listing.links.terms],
    ];
    const present: [string, string][] = [];
    for (const [label, url] of entries) {
        if (typeof url === "string" && url.length > 0) present.push([label, url]);
    }
    return present;
}

export function PluginDetailPage({ id }: { readonly id: string }) {
    const { navigate } = useRouter();
    const bridge = desktopBridge();
    const listing = catalogListing(id);
    const [record, setRecord] = useState<PluginRecordState | null | undefined>(undefined);
    const [login, setLogin] = useState<McpLoginState | undefined>(undefined);
    const [previewData, setPreviewData] = useState<PreviewData | undefined>(undefined);
    const [sheet, setSheet] = useState<Preview | undefined>(undefined);
    const [refusal, setRefusal] = useState<string | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [report, setReport] = useState<Report | undefined>(undefined);
    const [menu, setMenu] = useState<{ readonly x: number; readonly y: number } | undefined>(undefined);
    const [skillsExpanded, setSkillsExpanded] = useState(false);
    const [reload, setReload] = useState(0);
    const [signingIn, setSigningIn] = useState(false);
    const [signingOut, setSigningOut] = useState(false);

    const supported = listing !== undefined;
    const skills = listing === undefined ? [] : listingSkills(listing);
    const shownSkills = skillsExpanded ? skills : skills.slice(0, 5);
    const signIn = listing !== undefined && listingNeedsSignIn(listing);
    const serverName = listing?.mcp[0]?.name ?? listing?.id ?? id;

    useEffect(() => {
        if (bridge === undefined || listing === undefined) return undefined;
        let live = true;
        bridge.readPluginState(listing.id).then(
            (result) => { if (live) setRecord(result.ok ? result.record : null); },
            () => { if (live) setRecord(null); },
        );
        if (signIn) {
            bridge.readMcpLogin(serverName).then(
                (result) => { if (live) setLogin(result); },
                () => { if (live) setLogin({ signedIn: false }); },
            );
        }
        bridge.previewPluginInstall(listing.id).then(
            (result) => { if (live && result.ok) setPreviewData(result.preview); },
            () => undefined,
        );
        return () => {
            live = false;
        };
    }, [bridge, listing, reload, serverName, signIn]);

    useEffect(() => {
        const refresh = (): void => setReload((current) => current + 1);
        window.addEventListener("focus", refresh);
        return () => window.removeEventListener("focus", refresh);
    }, []);

    if (!supported || listing === undefined) {
        return (
            <div className="page-scroll"><div className="page"><div className="page-inner catalog-page" data-wide="true">
                <h1 className="catalog-title">Plugin not found</h1>
                <p className="catalog-lede">This build does not carry that plugin.</p>
                <button type="button" className="catalog-add" onClick={() => navigate({ kind: "customize" })}>Back to Plugins</button>
            </div></div></div>
        );
    }

    const name = listing.name;
    const loginLabel = record !== null && record !== undefined && record.enabled === false
        ? `${name} is turned off.`
        : loginStatusText(name, login);
    const canSignIn = record?.enabled !== false
        && (login === undefined || !login.signedIn || login.status === "expired");
    const installed = record !== null && record !== undefined;
    const enabled = record?.enabled ?? false;
    const previewServer = previewData?.mcp.servers.find((entry) => entry.name === serverName);
    const links = linkEntries(listing);

    async function openInstall(): Promise<void> {
        if (bridge === undefined || busy) return;
        setBusy(true);
        setReport(undefined);
        setRefusal(undefined);
        try {
            const result = await bridge.previewPluginInstall(listing!.id);
            if (result.ok) setSheet(result);
            else if ("reason" in result) setRefusal(result.reason);
        } catch {
            setRefusal(`Vera could not read the ${name} package.`);
        } finally {
            setBusy(false);
        }
    }

    async function confirmInstall(): Promise<void> {
        if (bridge === undefined || sheet === undefined || busy) return;
        setBusy(true);
        try {
            const result = await bridge.installPlugin(sheet.token);
            setSheet(undefined);
            if (result.ok) {
                setRecord({ name: result.result.preview.name, version: result.result.preview.version, enabled: true });
                setReload((current) => current + 1);
                if (result.result.preview.needs_host_restart && !(signIn && login?.signedIn !== true)) {
                    // No sign-in step follows, so load the plugin now instead of
                    // asking the person to reconnect by hand.
                    const reconnected = await bridge.reconnectWhenIdle();
                    setReport(reconnected.ok
                        ? { ok: true, message: `Installed ${name}. Vera reconnected to load it.` }
                        : { ok: false, message: `Installed ${name}, but Vera could not reconnect (${reconnected.reason}). Use Reconnect host (Ctrl+P).` });
                } else {
                    const notes = pluginRestartNotes(result.result.preview, { signIn: signIn && login?.signedIn !== true });
                    setReport({ ok: true, message: [`Installed ${name}.`, ...notes].join(" ") });
                }
            } else {
                setReport({ ok: false, message: result.reason });
            }
        } catch {
            setSheet(undefined);
            setReport({ ok: false, message: "Vera could not install that plugin." });
        } finally {
            setBusy(false);
        }
    }

    async function runMenu(command: string): Promise<void> {
        if (bridge === undefined) return;
        if (command === "toggle") {
            const result = await bridge.setPluginEnabled(listing!.id, !enabled);
            if (!result.ok) {
                setReport({ ok: false, message: result.reason });
                return;
            }
            setRecord((current) => current === null || current === undefined ? current : { ...current, enabled: result.enabled ?? !enabled });
            const reconnected = await bridge.reconnectWhenIdle();
            setReport(reconnected.ok
                ? { ok: true, message: result.message.replace(/ Restart the host.*$/, ". Vera reconnected to apply it.") }
                : { ok: false, message: `${result.message} Vera could not reconnect (${reconnected.reason}). Use Reconnect host (Ctrl+P).` });
            return;
        }
        if (command === "remove") {
            const result = await bridge.removePlugin(listing!.id);
            if (!result.ok) {
                setReport({ ok: false, message: result.reason });
                return;
            }
            setRecord(null);
            setReport({ ok: true, message: result.message });
            // The running host still holds the tools the plugin registered.
            const restarted = await bridge.reconnectWhenIdle({ force: true });
            if (!restarted.ok) {
                setReport({
                    ok: false,
                    message: `Removed ${name}, but Vera could not restart (${restarted.reason}). Use Reconnect host (Ctrl+P).`,
                });
            }
            return;
        }
        if (command === "reveal" && previewData !== undefined) {
            await bridge.revealFolder(previewData.source_path);
        }
    }

    function startPrompt(text: string): void {
        requestNewChatPrefill(text);
        navigate({ kind: "home" });
    }

    async function signOut(): Promise<void> {
        if (bridge === undefined || signingOut) return;
        setSigningOut(true);
        setReport(undefined);
        try {
            const result = await bridge.mcpSignOut(serverName);
            if (result.ok) {
                setLogin({ signedIn: false });
                setReport({
                    ok: true,
                    message: result.revoked === true
                        ? `Signed out. Vera revoked the sign-in at ${name} and is restarting.`
                        : `Signed out. Vera deleted the saved token. ${name} keeps it valid until it expires; revoke Vera in ${name} to end it sooner.`,
                });
                // A local delete alone leaves the running host with its client
                // and tools, so the host has to restart. Signing out does not
                // wait for a running turn.
                const restarted = await bridge.reconnectWhenIdle({ force: true });
                if (!restarted.ok) {
                    setReport({
                        ok: false,
                        message: `Signed out, but Vera could not restart (${restarted.reason}). Use Reconnect host (Ctrl+P).`,
                    });
                }
            } else {
                setReport({ ok: false, message: result.reason });
            }
        } catch {
            setReport({ ok: false, message: `Vera could not sign out of ${name}.` });
        } finally {
            setSigningOut(false);
        }
    }

    async function startSignIn(): Promise<void> {
        if (bridge === undefined || signingIn) return;
        setSigningIn(true);
        setReport(undefined);
        try {
            const result = await bridge.mcpLogin(serverName);
            if (result.ok) {
                setLogin({ signedIn: true });
                setSigningIn(false);
                setReport({ ok: true, message: `Signed in to ${name}. Reconnecting Vera to load its tools.` });
                const reconnected = await bridge.reconnectWhenIdle();
                if (!reconnected.ok) {
                    setReport({
                        ok: false,
                        message: `Signed in to ${name}, but Vera could not reconnect (${reconnected.reason}). Use Reconnect host (Ctrl+P).`,
                    });
                } else {
                    setReport({ ok: true, message: `Signed in to ${name}. Vera is restarting to load the ${name} tools.` });
                    const checked = await waitForConnection(bridge, serverName);
                    if (checked !== undefined) setLogin(checked);
                    if (checked?.status === "ok") {
                        showToast(`Connected to ${name}.`, "success");
                    } else if (checked?.status === "expired") {
                        showToast(`${name} rejected the saved sign-in. Sign in again.`, "warning");
                    } else if (checked?.status === "unreachable") {
                        showToast(`${name} is signed in, but ${name} could not be reached.`, "warning");
                    } else if (checked?.status === "renewing") {
                        showToast(`${name} sign-in expired; Vera renews it when it next uses ${name}.`, "warning");
                    } else {
                        showToast(`${name} is still connecting. Check the plugin page.`, "warning");
                    }
                }
            } else if (result.reason === "login cancelled") {
                setReport({ ok: true, message: "Sign-in cancelled." });
            } else {
                setReport({ ok: false, message: result.reason });
            }
        } catch {
            setReport({ ok: false, message: `${name} sign-in failed.` });
        } finally {
            setSigningIn(false);
        }
    }

    const entries: readonly MenuEntry[] = [
        ...(installed ? [
            { kind: "item" as const, label: enabled ? "Turn off" : "Turn on", command: "toggle" },
            { kind: "item" as const, label: "Remove", command: "remove" },
            { kind: "separator" as const },
        ] : []),
        ...(previewData === undefined ? [] : [
            { kind: "item" as const, label: "Open folder", command: "reveal" },
        ]),
    ];

    return (
        <div className="page-scroll">
            <div className="page">
                <div className="page-inner catalog-page plugin-detail-page" data-wide="true">
                    <button type="button" className="plugin-breadcrumb" onClick={() => navigate({ kind: "customize" })} data-plugin-breadcrumb>
                        Plugins <ChevronRightIcon /> <span>{name}</span>
                    </button>

                    <header className="plugin-detail-head">
                        <span className="plugin-detail-tile"><BlocksIcon /></span>
                        <div className="plugin-detail-title">
                            <h1>{name}</h1>
                            <p>By {listing.publisher} • {listing.tagline}</p>
                        </div>
                        <div className="plugin-detail-actions">
                            <button
                                type="button"
                                className="catalog-row-action"
                                aria-label="More actions"
                                aria-haspopup="menu"
                                data-plugin-detail-menu
                                onClick={(event) => {
                                    const box = event.currentTarget.getBoundingClientRect();
                                    setMenu({ x: box.right - 8, y: box.bottom + 6 });
                                }}
                            >
                                <MoreIcon />
                            </button>
                            <button
                                type="button"
                                className={installed ? "plugin-installed" : "catalog-add"}
                                data-plugin-detail-install
                                disabled={busy || installed || bridge === undefined}
                                onClick={() => { void openInstall(); }}
                            >
                                <PlusIcon />
                                {installed ? "Installed" : "Install plugin"}
                            </button>
                        </div>
                    </header>

                    {report === undefined ? null : (
                        <p className="catalog-note" role="status" data-tone={report.ok ? undefined : "danger"}>{report.message}</p>
                    )}

                    <div className="plugin-banner">
                        {listing.prompts.map((prompt) => (
                            <div className="plugin-prompt" key={prompt.text}>
                                <span className="plugin-prompt-app" style={{ color: prompt.accent }}>
                                    <BlocksIcon />
                                    {name}
                                </span>
                                <span className="plugin-prompt-text">{prompt.text}</span>
                                <button
                                    type="button"
                                    className="plugin-prompt-go"
                                    aria-label={`Start a chat with: ${prompt.text}`}
                                    onClick={() => startPrompt(prompt.text)}
                                >
                                    <ArrowRightIcon />
                                </button>
                            </div>
                        ))}
                    </div>

                    <p className="plugin-detail-description">{listing.description}</p>

                    {installed && signIn ? (
                        <div className="plugin-login" data-signed-in={login?.signedIn === true}>
                            <span>{loginLabel}</span>
                            {canSignIn ? (
                                <button
                                    type="button"
                                    className="catalog-add"
                                    data-plugin-sign-in
                                    disabled={signingIn || bridge === undefined}
                                    onClick={() => { void startSignIn(); }}
                                >
                                    {signingIn ? `Waiting for ${name}...` : `Sign in to ${name}`}
                                </button>
                            ) : null}
                            {signingIn ? (
                                <button
                                    type="button"
                                    className="ghost-btn"
                                    data-plugin-sign-in-cancel
                                    onClick={() => { bridge?.mcpLoginCancel(); }}
                                >
                                    Cancel
                                </button>
                            ) : null}
                            {login?.signedIn === true ? (
                                <button
                                    type="button"
                                    className="catalog-add"
                                    data-plugin-sign-out
                                    disabled={signingOut || bridge === undefined}
                                    onClick={() => { void signOut(); }}
                                >
                                    {signingOut ? "Signing out..." : "Sign out"}
                                </button>
                            ) : null}
                        </div>
                    ) : null}

                    {installed && listing.id === "slack" ? <SlackBotSection bridge={bridge} /> : null}

                    <Section title="Apps" count={1}>
                        <Row name={listing.app.name} description={listing.app.description} />
                    </Section>

                    <Section title="MCP servers" count={listing.mcp.length}>
                        {listing.mcp.map((entry) => (
                            <Row
                                key={entry.name}
                                name={entry.name}
                                description={`${previewServer === undefined
                                    ? entry.transport
                                    : previewServer.transport === "http" ? "Streamable HTTP" : "stdio"}${entry.signIn ? " · Needs sign-in" : ""}`}
                            />
                        ))}
                    </Section>

                    <Section title="Skills" count={skills.length}>
                        {shownSkills.map((skill) => (
                            <Row key={skill.name} name={skill.name} description={skill.description} />
                        ))}
                        {skills.length > 5 && !skillsExpanded ? (
                            <button type="button" className="plugin-see-more" onClick={() => setSkillsExpanded(true)}>
                                {seeMoreLabel(skills.slice(5).map((skill) => skill.name))}
                            </button>
                        ) : null}
                    </Section>

                    <Section title="Information">
                        <dl className="plugin-info">
                            <dt>Capabilities</dt><dd>{listing.capabilities.join(", ")}</dd>
                            <dt>Developer</dt><dd>{listing.publisher}</dd>
                            <dt>Category</dt><dd>{listing.category}</dd>
                            <dt>Version</dt><dd>{record?.version ?? listing.version}</dd>
                            {links.length > 0 ? (
                                <>
                                    <dt>Links</dt>
                                    <dd className="plugin-links">
                                        {links.map(([label, url]) => (
                                            <button
                                                key={label}
                                                type="button"
                                                className="plugin-link"
                                                onClick={() => { void bridge?.openExternalUrl(url); }}
                                            >
                                                <GlobeIcon />
                                                {label}
                                            </button>
                                        ))}
                                    </dd>
                                </>
                            ) : null}
                        </dl>
                        <p className="plugin-notice">{listing.notice}</p>
                    </Section>

                    {menu === undefined ? null : (
                        <ContextMenu
                            entries={entries}
                            x={menu.x}
                            y={menu.y}
                            align="end"
                            onRun={(command) => {
                                setMenu(undefined);
                                void runMenu(command);
                            }}
                            onClose={() => setMenu(undefined)}
                        />
                    )}
                    {refusal === undefined ? null : <PluginInstallRefusal reason={refusal} onClose={() => setRefusal(undefined)} />}
                    {sheet === undefined ? null : (
                        <PluginInstallPreview
                            preview={sheet.preview}
                            signIn={signIn && login?.signedIn !== true}
                            busy={busy}
                            onCancel={() => setSheet(undefined)}
                            onInstall={() => { void confirmInstall(); }}
                        />
                    )}
                </div>
            </div>
        </div>
    );
}

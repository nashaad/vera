import { useEffect, useRef, useState } from "react";

import type { MenuEntry } from "../../commands/menus.ts";
import { MoreIcon } from "../../components/Icons.tsx";
import type { DesktopBridge, ProviderStatus } from "../../protocol/bridge.ts";
import { ProviderLogo } from "../../models/provider-icons.tsx";
import { REFRESH_RUNNING_NOTICE, beginCatalogRefresh, clearCatalogRefresh, endCatalogRefresh, modelsRefreshedNotice, providerRefreshOwner, refreshedModelCount, registerCatalogReload, reloadCatalogPages, sameCatalogRefreshOwner, useCatalogRefresh } from "../../models/catalog-refresh.ts";
import { useDefaultAction } from "../../overlays/useDefaultAction.ts";
import { ContextMenu } from "../../workbench/ContextMenu.tsx";
import { availableProviderLabel, connectedProviderLabel, customProviderHost } from "./provider-labels.ts";
import { useSettingRow } from "./RowHighlight.tsx";

// The list shows this many rows per section until Show all.
const VISIBLE_ROWS = 5;

interface ProviderCardsProps {
    readonly bridge: DesktopBridge;
    readonly providers: readonly ProviderStatus[];
    readonly refreshableProviders?: readonly string[];
    readonly runningProvider: string | undefined;
    readonly modelCounts: ReadonlyMap<string, number>;
    readonly onConnect: (provider: ProviderStatus) => void;
    readonly onCustom: () => void;
    readonly onReload: () => void;
}

function addDetail(provider: ProviderStatus): string {
    if (provider.custom) return "Any OpenAI-compatible endpoint by its base URL.";
    const label = availableProviderLabel(provider);
    if (label === "Local") return "Runs on this machine";
    if (label === "Sign in") return "Sign in with your account";
    return "API key";
}

function connectedDetail(provider: ProviderStatus, countText: string, inUse: boolean): readonly string[] {
    return [
        labelText(provider),
        countText,
        ...(inUse ? ["in use by this chat"] : []),
        ...(provider.enabled ? [] : ["Off"]),
        ...(customProviderHost(provider) === "" ? [] : [customProviderHost(provider)]),
    ];
}

function labelText(provider: ProviderStatus): string {
    return connectedProviderLabel(provider);
}

export function ProviderCards({ bridge, providers, refreshableProviders, runningProvider, modelCounts, onConnect, onCustom, onReload }: ProviderCardsProps) {
    const [allConnected, setAllConnected] = useState(false);
    const [allAvailable, setAllAvailable] = useState(false);
    const reloadRef = useRef(onReload);
    reloadRef.current = onReload;
    useEffect(() => registerCatalogReload(bridge, () => reloadRef.current()), [bridge]);
    const connected = providers.filter((provider) => provider.connected);
    const available = providers.filter((provider) => !provider.connected);
    const customRow = useSettingRow("providers.custom");
    const countText = (provider: string): string => {
        const count = modelCounts.get(provider) ?? 0;
        return `${count} ${count === 1 ? "model" : "models"}`;
    };
    const connectedShown = allConnected ? connected : connected.slice(0, VISIBLE_ROWS);
    const addShown = allAvailable ? available : available.slice(0, VISIBLE_ROWS);

    return (
        <div className="provider-card provider-card-list">
            <div className="provider-section">
                <div className="provider-section-head">
                    <h2>Connected</h2>
                    <button type="button" className="provider-show-all" onClick={() => setAllConnected(true)}>Show all →</button>
                </div>
                {connected.length === 0 ? <p className="provider-empty">No providers are connected yet.</p> : null}
                {connectedShown.map((provider) => (
                    <ConnectedProviderRow
                        key={provider.id}
                        bridge={bridge}
                        provider={provider}
                        countText={countText(provider.id)}
                        inUse={provider.id === runningProvider}
                        canRefresh={(refreshableProviders ?? []).includes(provider.id)}
                        onConnect={() => onConnect(provider)}
                        onReload={onReload}
                    />
                ))}
            </div>
            <div className="provider-section">
                <div className="provider-section-head">
                    <h2>Add a provider</h2>
                    <button type="button" className="provider-show-all" onClick={() => setAllAvailable(true)}>Show all →</button>
                </div>
                {addShown.map((provider) => (
                    <button type="button" className="provider-card-row" key={provider.id} onClick={() => onConnect(provider)}>
                        <ProviderLogo provider={provider.id} name={provider.name} className="provider-row-logo" />
                        <span className="provider-card-main">
                            <span className="provider-card-name">{provider.name}</span>
                            <span className="provider-card-detail">
                                <span className="provider-card-label">{availableProviderLabel(provider)}</span> · {addDetail(provider)}
                            </span>
                        </span>
                        <span className="provider-card-action"><span aria-hidden="true">+</span> Connect</span>
                    </button>
                ))}
                <button type="button" className="provider-card-row provider-card-custom" {...customRow} onClick={onCustom}>
                    <ProviderLogo provider="custom" name="Custom provider" className="provider-row-logo" />
                    <span className="provider-card-main">
                        <span className="provider-card-name">Custom provider</span>
                        <span className="provider-card-detail">
                            <span className="provider-card-label">Custom</span> · <span className="provider-card-description">Any OpenAI-compatible endpoint by its base URL.</span>
                        </span>
                    </span>
                    <span className="provider-card-action"><span aria-hidden="true">+</span> Connect</span>
                </button>
                {allAvailable || available.length <= VISIBLE_ROWS ? null : (
                    <button type="button" className="provider-card-more" onClick={() => setAllAvailable(true)}>
                        and {available.length - VISIBLE_ROWS} more
                    </button>
                )}
            </div>
            <p className="provider-card-note">Turning a provider off keeps its setup and stops new use. Sessions already on its models finish.</p>
        </div>
    );
}

const MENU_ENTRIES: readonly MenuEntry[] = [
    { kind: "item", label: "Refresh models", command: "refresh" },
    { kind: "item", label: "Edit key", command: "edit" },
    { kind: "item", label: "Forget", command: "forget" },
];

function menuEntries(canRefresh: boolean): readonly MenuEntry[] {
    if (canRefresh) return MENU_ENTRIES;
    return MENU_ENTRIES.filter((entry) => entry.kind !== "item" || entry.command !== "refresh");
}

interface ProviderForgetConfirmationProps {
    readonly name: string;
    readonly busy: boolean;
    readonly onForget: () => void;
    readonly onCancel: () => void;
}

export function ProviderForgetConfirmation({ name, busy, onForget, onCancel }: ProviderForgetConfirmationProps) {
    const confirmation = useRef<HTMLDivElement>(null);
    useDefaultAction(confirmation, !busy);
    return (
        <div ref={confirmation} className="provider-card-confirm">
            <span>Forget {name}? Vera removes its saved connection and what it learned about its models.</span>
            <button type="button" className="button" data-default-action disabled={busy} onClick={onForget}>Forget</button>
            <button type="button" className="button" onClick={onCancel}>Cancel</button>
        </div>
    );
}

interface ConnectedProviderRowProps {
    readonly bridge: DesktopBridge;
    readonly provider: ProviderStatus;
    readonly countText: string;
    readonly inUse: boolean;
    readonly canRefresh: boolean;
    readonly onConnect: () => void;
    readonly onReload: () => void;
}

interface ConnectedProviderRowViewProps {
    readonly provider: ProviderStatus;
    readonly countText?: string;
    readonly inUse: boolean;
    readonly canRefresh: boolean;
    readonly busy: boolean;
    readonly confirming: boolean;
    readonly failure?: string;
    readonly notice?: string;
    readonly onOpen: () => void;
    readonly onToggle: () => void;
    readonly onRefresh: () => void;
    readonly onForget: () => void;
    readonly onConfirmForget: () => void;
    readonly onCancel: () => void;
}

export function ConnectedProviderRowView({
    provider,
    countText,
    inUse,
    canRefresh,
    busy,
    confirming,
    failure,
    notice,
    onOpen,
    onToggle,
    onRefresh,
    onForget,
    onConfirmForget,
    onCancel,
}: ConnectedProviderRowViewProps) {
    const [menu, setMenu] = useState<{ readonly x: number; readonly y: number; readonly top: number } | undefined>(undefined);
    const detail = connectedDetail(provider, countText ?? "", inUse);
    const run = (command: string): void => {
        if (command === "refresh") onRefresh();
        else if (command === "edit") onOpen();
        else if (command === "forget") onForget();
    };
    return (
        <div
            className="provider-card-entry"
            role="group"
            aria-label={provider.name}
            tabIndex={0}
            onClick={(event) => {
                if (confirming) return;
                if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
                if (event.target instanceof HTMLElement && event.target.closest("button") !== null) return;
                onOpen();
            }}
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    if (!confirming) onOpen();
                }
            }}
        >
            <div className="provider-card-row provider-card-connected-row">
                <ProviderLogo provider={provider.id} name={provider.name} className="provider-row-logo" />
                <span className="provider-card-main">
                    <span className="provider-card-name">{provider.name}</span>
                    <span className="provider-card-detail">
                        <span className="provider-card-label">{detail[0]}</span>
                        {detail.slice(1).map((part) => <span key={part}> · {part}</span>)}
                    </span>
                </span>
                <button
                    type="button"
                    className="appearance-switch"
                    role="switch"
                    aria-checked={provider.enabled}
                    aria-label={`${provider.name} on`}
                    title={provider.enabled ? "Turn off" : "Turn on"}
                    disabled={busy}
                    onClick={(event) => { event.stopPropagation(); onToggle(); }}
                ><span className="appearance-switch-knob" /></button>
                <button
                    type="button"
                    className="provider-dots"
                    aria-label={`More actions for ${provider.name}`}
                    aria-haspopup="menu"
                    onClick={(event) => {
                        event.stopPropagation();
                        const box = event.currentTarget.getBoundingClientRect();
                        setMenu({ x: box.right - 8, y: box.bottom + 4, top: box.top });
                    }}
                >
                    <MoreIcon />
                </button>
            </div>
            {confirming ? (
                <ProviderForgetConfirmation
                    name={provider.name}
                    busy={busy}
                    onForget={onConfirmForget}
                    onCancel={onCancel}
                />
            ) : null}
            {failure === undefined ? null : <p role="alert">{failure}</p>}
            {notice === undefined ? null : <p role="status">{notice}</p>}
            {menu === undefined ? null : (
                <ContextMenu
                    entries={menuEntries(canRefresh)}
                    x={menu.x}
                    y={menu.y}
                    anchorTop={menu.top}
                    align="end"
                    onRun={run}
                    onClose={() => setMenu(undefined)}
                />
            )}
        </div>
    );
}

export function providerEnabledNotice(enabled: boolean, warning: string | undefined): string | undefined {
    return enabled ? warning : undefined;
}

function ConnectedProviderRow({ bridge, provider, countText, inUse, canRefresh, onConnect, onReload }: ConnectedProviderRowProps) {
    const [confirming, setConfirming] = useState(false);
    const [localBusy, setLocalBusy] = useState(false);
    const [localFailure, setLocalFailure] = useState<string>();
    const [localNotice, setLocalNotice] = useState<string>();
    const owner = providerRefreshOwner(provider.id);
    const refreshState = useCatalogRefresh(bridge);
    const ownedRefresh = sameCatalogRefreshOwner(refreshState.owner, owner) ? refreshState : undefined;
    const refreshing = ownedRefresh?.running === true;
    const busy = localBusy || refreshing;
    const sharedNotice = ownedRefresh?.notice;
    const failure = localFailure ?? (sharedNotice?.tone === "alert" ? sharedNotice.text : undefined);
    const notice = localNotice ?? (sharedNotice?.tone === "status" ? sharedNotice.text : undefined);

    useEffect(() => {
        if (!refreshState.running) setLocalNotice((current) => current === REFRESH_RUNNING_NOTICE ? undefined : current);
    }, [refreshState.running]);

    useEffect(() => () => {
        clearCatalogRefresh(bridge, providerRefreshOwner(provider.id), false);
    }, [bridge, provider.id]);

    function clearStatus(): void {
        setLocalFailure(undefined);
        setLocalNotice(undefined);
        clearCatalogRefresh(bridge, owner);
    }

    async function setEnabled(enabled: boolean): Promise<void> {
        setLocalBusy(true);
        clearStatus();
        try {
            const result = await bridge.setProviderEnabled(provider.id, enabled);
            if (!result.ok) {
                setLocalFailure(result.reason);
                return;
            }
            const nextNotice = providerEnabledNotice(enabled, result.warning);
            if (nextNotice !== undefined) {
                setLocalNotice(nextNotice);
            }
            onReload();
        } catch {
            setLocalFailure("The host is not connected.");
        } finally {
            setLocalBusy(false);
        }
    }

    async function refresh(): Promise<void> {
        if (!beginCatalogRefresh(bridge, owner, "Refreshing models…")) {
            setLocalFailure(undefined);
            setLocalNotice(REFRESH_RUNNING_NOTICE);
            return;
        }
        setLocalFailure(undefined);
        setLocalNotice(undefined);
        try {
            const result = await bridge.refreshCatalog(provider.id);
            if (!result.ok) {
                endCatalogRefresh(bridge, { tone: "alert", text: result.reason });
                return;
            }
            const text = modelsRefreshedNotice(refreshedModelCount(result.settings, [provider.id]));
            const reloading = reloadCatalogPages(bridge);
            endCatalogRefresh(bridge, { tone: "status", text });
            await reloading;
        } catch {
            endCatalogRefresh(bridge, { tone: "alert", text: "The host is not connected." });
        }
    }

    async function forget(): Promise<void> {
        setLocalBusy(true);
        clearStatus();
        try {
            const result = await bridge.forgetProvider(provider.id);
            if (!result.ok) {
                setLocalFailure(result.reason);
                return;
            }
            setConfirming(false);
            onReload();
        } catch {
            setLocalFailure("The host is not connected.");
        } finally {
            setLocalBusy(false);
        }
    }

    return (
        <ConnectedProviderRowView
            provider={provider}
            countText={countText}
            inUse={inUse}
            canRefresh={canRefresh}
            busy={busy}
            confirming={confirming}
            {...(failure === undefined ? {} : { failure })}
            {...(notice === undefined ? {} : { notice })}
            onOpen={() => { clearStatus(); onConnect(); }}
            onToggle={() => { void setEnabled(!provider.enabled); }}
            onRefresh={() => { void refresh(); }}
            onForget={() => { clearStatus(); setConfirming(true); }}
            onConfirmForget={() => { void forget(); }}
            onCancel={() => { clearStatus(); setConfirming(false); }}
        />
    );
}

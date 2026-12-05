import { useCallback, useEffect, useState, type MouseEvent } from "react";

import "../../styles/search-providers.css";
import { MoreIcon, WarningIcon } from "../../components/Icons.tsx";
import type { MenuEntry } from "../../commands/menus.ts";
import type {
    DesktopBridge,
    SearchProviderAction,
    SearchProviderChoice,
    SearchProviderRow,
    SearchProvidersState,
} from "../../protocol/bridge.ts";
import { ContextMenu } from "../../workbench/ContextMenu.tsx";
import { canMove, keySourceLabel, serviceDescription } from "./search-providers.ts";

const UNREADABLE = "The window could not read the search providers.";
const DISCONNECTED = "The desktop app could not read the search settings. Reopen the window and try again.";
const VERIFY_NOTE = "Runs one small real search, which may incur service charges.";

type LoadState =
    | { readonly status: "loading" }
    | { readonly status: "failed"; readonly reason: string }
    | { readonly status: "ready"; readonly state: SearchProvidersState };

interface KeyEntry {
    // Connect saves the key and adds the provider; set replaces a connected provider's key.
    readonly mode: "connect" | "set";
    readonly id: string;
    readonly label: string;
}

type RowResult =
    | { readonly status: "running" }
    | { readonly status: "ok"; readonly count: number }
    | { readonly status: "failed"; readonly reason: string };

interface MenuState {
    readonly provider: SearchProviderRow;
    readonly index: number;
    readonly x: number;
    readonly y: number;
    readonly top: number;
}

// The same configuration the terminal's /search-providers writes: keys in the home's credential store, order
// and enabled state in the extension's folder. Both clients read the same files, so either sees the other's change.
export function SearchProvidersSection() {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const [load, setLoad] = useState<LoadState>({ status: "loading" });
    const [token, setToken] = useState(0);
    const [busy, setBusy] = useState<string>();
    const [results, setResults] = useState<Readonly<Record<string, RowResult>>>({});
    const [notice, setNotice] = useState<{ readonly tone: "status" | "alert"; readonly text: string }>();
    const [keyEntry, setKeyEntry] = useState<KeyEntry>();
    const [keyValue, setKeyValue] = useState("");
    const [menu, setMenu] = useState<MenuState>();

    useEffect(() => {
        if (bridge === undefined) return;
        let live = true;
        bridge.readSearchProviders().then(
            (result) => {
                if (!live) return;
                if (result.ok) setLoad({ status: "ready", state: result.state });
                else setLoad({ status: "failed", reason: result.reason });
            },
            () => {
                if (live) setLoad({ status: "failed", reason: UNREADABLE });
            },
        );
        return () => {
            live = false;
        };
    }, [bridge, token]);

    const reload = useCallback(() => {
        setLoad({ status: "loading" });
        setToken((value) => value + 1);
    }, []);

    const closeKeyEntry = useCallback(() => {
        setKeyEntry(undefined);
        setKeyValue("");
    }, []);

    async function run(action: SearchProviderAction, done: string): Promise<boolean> {
        if (bridge === undefined) return false;
        setBusy(action.id);
        setNotice(undefined);
        try {
            const result = await bridge.changeSearchProviders(action);
            if (!result.ok) {
                setNotice({ tone: "alert", text: result.reason });
                return false;
            }
            setLoad({ status: "ready", state: result.state });
            setNotice({ tone: "status", text: done });
            return true;
        } catch {
            setNotice({ tone: "alert", text: DISCONNECTED });
            return false;
        } finally {
            setBusy(undefined);
        }
    }

    function startConnect(provider: SearchProviderChoice): void {
        // The host reports its own environment key; a missing key needs masked entry first.
        if (provider.requiresKey && provider.keySource === "missing") {
            setKeyEntry({ mode: "connect", id: provider.id, label: provider.label });
            setKeyValue("");
            return;
        }
        void run({ kind: "connect", id: provider.id }, `${provider.label} connected. Changes apply to the next search.`);
    }

    function saveKey(): void {
        const entry = keyEntry;
        const key = keyValue.trim();
        if (entry === undefined || key === "") return;
        forgetResult(entry.id);
        void run(
            entry.mode === "connect" ? { kind: "connect", id: entry.id, key } : { kind: "setKey", id: entry.id, key },
            entry.mode === "connect" ? `${entry.label} connected. Changes apply to the next search.` : "API key saved.",
        ).then((saved) => {
            if (saved) closeKeyEntry();
        });
    }

    async function verify(provider: SearchProviderRow): Promise<void> {
        if (bridge === undefined) return;
        setResults((all) => ({ ...all, [provider.id]: { status: "running" } }));
        setNotice(undefined);
        try {
            const result = await bridge.verifySearchProvider(provider.id);
            setResults((all) => ({
                ...all,
                [provider.id]: result.ok ? { status: "ok", count: result.count } : { status: "failed", reason: result.reason },
            }));
        } catch {
            setResults((all) => ({ ...all, [provider.id]: { status: "failed", reason: DISCONNECTED } }));
        }
    }

    function forgetResult(id: string): void {
        setResults((all) => {
            const next = { ...all };
            delete next[id];
            return next;
        });
    }

    const state = load.status === "ready" ? load.state : undefined;
    const running = Object.values(results).some((result) => result.status === "running");
    const idle = busy === undefined && !running && state?.hostRunning === true;

    function openMenu(event: MouseEvent<HTMLButtonElement>, provider: SearchProviderRow, index: number): void {
        const box = event.currentTarget.getBoundingClientRect();
        setMenu({ provider, index, x: box.right, y: box.bottom + 4, top: box.top });
    }

    function menuEntries(current: MenuState): MenuEntry[] {
        const { provider, index } = current;
        const count = state?.providers.length ?? 0;
        return [
            { kind: "item", label: "Move up", command: "move-up", disabled: !idle || !canMove(index, count, "up") },
            { kind: "item", label: "Move down", command: "move-down", disabled: !idle || !canMove(index, count, "down") },
            { kind: "separator" },
            ...(provider.requiresKey
                ? [{ kind: "item" as const, label: "Set key", command: "set-key", disabled: !idle }]
                : []),
            ...(provider.requiresKey && provider.keySource === "saved"
                ? [{ kind: "item" as const, label: "Remove key", command: "remove-key", disabled: !idle }]
                : []),
            { kind: "item", label: "Verify", command: "verify", disabled: !idle, title: VERIFY_NOTE, description: VERIFY_NOTE },
            ...(provider.removable
                ? [
                    { kind: "separator" as const },
                    { kind: "item" as const, label: "Remove", command: "remove", disabled: !idle },
                ]
                : []),
        ];
    }

    function runMenu(command: string): void {
        const current = menu;
        if (current === undefined) return;
        setMenu(undefined);
        const provider = current.provider;
        if (command === "move-up" || command === "move-down") {
            void run(
                { kind: "move", id: provider.id, direction: command === "move-up" ? "up" : "down" },
                "Order saved. Changes apply to the next search.",
            );
        } else if (command === "set-key") {
            forgetResult(provider.id);
            setKeyEntry({ mode: "set", id: provider.id, label: provider.label });
            setKeyValue("");
        } else if (command === "remove-key") {
            forgetResult(provider.id);
            void run({ kind: "removeKey", id: provider.id }, "Saved key removed.");
        } else if (command === "verify") {
            void verify(provider);
        } else if (command === "remove") {
            if (keyEntry?.id === provider.id) closeKeyEntry();
            void run({ kind: "remove", id: provider.id }, `${provider.label} removed.`).then((removed) => {
                if (removed) forgetResult(provider.id);
            });
        }
    }

    return (
        <>
            <h1>Web search</h1>
            <p className="settings-lede">Vera tries these in order, skipping any that are off or have no key.</p>
            {bridge === undefined ? <p className="settings-muted">This window has no host bridge.</p> : null}
            {load.status === "loading" ? <p className="settings-muted">Reading search providers…</p> : null}
            {load.status === "failed" ? (
                <div className="provider-failure">
                    <WarningIcon className="provider-failure-icon" />
                    <span>{load.reason}</span>
                    <button type="button" className="button" onClick={reload}>Try again</button>
                </div>
            ) : null}
            {notice === undefined ? null : (
                <p role={notice.tone} className={notice.tone === "alert" ? "search-provider-notice-alert" : "search-provider-notice"}>{notice.text}</p>
            )}
            {state !== undefined && !state.hostRunning ? (
                <div className="provider-failure" role="status">
                    <WarningIcon className="provider-failure-icon" />
                    <span>The host is not running. Keys saved in this home are shown; environment keys are not checked.</span>
                    <button type="button" className="button" onClick={reload}>Try again</button>
                </div>
            ) : null}
            {state !== undefined && state.hostRunning && !state.keySourcesReported ? (
                <p className="settings-muted" role="status">
                    This host does not report environment keys. Saved keys are shown; environment keys are not checked.
                </p>
            ) : null}
            {state === undefined ? null : (
                <div className="provider-cards">
                    <section className="provider-card search-provider-card" aria-label="Connected providers">
                        <h2>Connected</h2>
                        {state.providers.length === 0 ? (
                            state.hostRunning
                                ? <p className="search-provider-empty">No providers connected. A search fails until you connect one.</p>
                                : null
                        ) : state.providers.map((provider, index) => (
                            <SearchProviderConnectedRow
                                key={provider.id}
                                provider={provider}
                                position={index + 1}
                                count={state.providers.length}
                                idle={idle}
                                moreDisabled={!state.hostRunning}
                                menuOpen={menu?.provider.id === provider.id}
                                result={results[provider.id]}
                                keyOpen={keyEntry?.mode === "set" && keyEntry.id === provider.id}
                                busy={busy !== undefined}
                                keyValue={keyValue}
                                onToggle={() => void run(
                                    { kind: "enable", id: provider.id, enabled: !provider.enabled },
                                    "Saved. Changes apply to the next search.",
                                )}
                                onMore={(event) => openMenu(event, provider, index)}
                                onKeyChange={setKeyValue}
                                onKeySave={saveKey}
                                onKeyCancel={closeKeyEntry}
                            />
                        ))}
                    </section>
                    <section className="provider-card search-provider-card" aria-label="Add a service">
                        <h2>Add a service</h2>
                        {state.available.length === 0 ? (
                            <p className="search-provider-empty">Every loaded provider is connected.</p>
                        ) : state.available.map((provider) => (
                            <SearchProviderAvailableRow
                                key={provider.id}
                                provider={provider}
                                idle={idle}
                                connecting={keyEntry?.mode === "connect" && keyEntry.id === provider.id}
                                busy={busy !== undefined}
                                keyValue={keyValue}
                                onConnect={() => startConnect(provider)}
                                onKeyChange={setKeyValue}
                                onKeySave={saveKey}
                                onKeyCancel={closeKeyEntry}
                            />
                        ))}
                    </section>
                </div>
            )}
            {menu === undefined ? null : (
                <ContextMenu
                    entries={menuEntries(menu)}
                    x={menu.x}
                    y={menu.y}
                    anchorTop={menu.top}
                    align="end"
                    onRun={runMenu}
                    onClose={() => setMenu(undefined)}
                />
            )}
        </>
    );
}

interface ConnectedRowProps {
    readonly provider: SearchProviderRow;
    readonly position: number;
    readonly count: number;
    readonly idle: boolean;
    readonly moreDisabled: boolean;
    readonly menuOpen: boolean;
    readonly result: RowResult | undefined;
    readonly keyOpen: boolean;
    readonly busy: boolean;
    readonly keyValue: string;
    readonly onToggle: () => void;
    readonly onMore: (event: MouseEvent<HTMLButtonElement>) => void;
    readonly onKeyChange: (value: string) => void;
    readonly onKeySave: () => void;
    readonly onKeyCancel: () => void;
}

export function SearchProviderConnectedRow({
    provider,
    position,
    count,
    idle,
    moreDisabled,
    menuOpen,
    result,
    keyOpen,
    busy,
    keyValue,
    onToggle,
    onMore,
    onKeyChange,
    onKeySave,
    onKeyCancel,
}: ConnectedRowProps) {
    const source = keySourceLabel(provider);
    return (
        <div className="search-provider-entry" role="group" aria-label={provider.label}>
            <div className="provider-card-row search-provider-row">
                <span className="provider-card-main search-provider-main">
                    <span className="provider-card-name">{provider.label}</span>
                    <span className="search-provider-meta">
                        {source === "" ? null : (
                            <span className="search-provider-source" data-key-source={provider.keySource}>{source}</span>
                        )}
                        {result === undefined ? null : (
                            <>
                                {source === "" ? null : <span className="search-provider-dot" aria-hidden="true">·</span>}
                                <span
                                    className={result.status === "failed" ? "search-provider-result search-provider-result-alert" : "search-provider-result"}
                                    role={result.status === "failed" ? "alert" : "status"}
                                >
                                    {resultText(result)}
                                </span>
                            </>
                        )}
                    </span>
                </span>
                <span className="search-provider-controls">
                    <button
                        type="button"
                        role="switch"
                        className="appearance-switch"
                        aria-checked={provider.enabled}
                        aria-label={`${provider.label} ${provider.enabled ? "enabled" : "disabled"}, position ${position} of ${count}`}
                        title={provider.enabled ? "Turn off" : "Turn on"}
                        disabled={!idle}
                        onClick={onToggle}
                    >
                        <span className="appearance-switch-knob" />
                    </button>
                    <button
                        type="button"
                        className="icon-button search-provider-more"
                        aria-label={`More actions for ${provider.label}`}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        disabled={moreDisabled}
                        onClick={onMore}
                    >
                        <MoreIcon />
                    </button>
                </span>
            </div>
            {keyOpen ? (
                <SearchProviderKeyForm
                    label={provider.label}
                    value={keyValue}
                    busy={busy}
                    onChange={onKeyChange}
                    onSave={onKeySave}
                    onCancel={onKeyCancel}
                />
            ) : null}
        </div>
    );
}

interface AvailableRowProps {
    readonly provider: SearchProviderChoice;
    readonly idle: boolean;
    readonly connecting: boolean;
    readonly busy: boolean;
    readonly keyValue: string;
    readonly onConnect: () => void;
    readonly onKeyChange: (value: string) => void;
    readonly onKeySave: () => void;
    readonly onKeyCancel: () => void;
}

export function SearchProviderAvailableRow({
    provider,
    idle,
    connecting,
    busy,
    keyValue,
    onConnect,
    onKeyChange,
    onKeySave,
    onKeyCancel,
}: AvailableRowProps) {
    const description = serviceDescription(provider);
    return (
        <div className="search-provider-entry">
            <button type="button" className="provider-card-row" disabled={!idle} onClick={onConnect}>
                <span className="provider-card-main">
                    <span className="provider-card-name">{provider.label}</span>
                    {description === undefined ? null : <span className="provider-card-description">{description}</span>}
                </span>
                <span className="provider-card-action"><span aria-hidden="true">+</span> Connect</span>
            </button>
            {connecting ? (
                <SearchProviderKeyForm
                    label={provider.label}
                    value={keyValue}
                    busy={busy}
                    onChange={onKeyChange}
                    onSave={onKeySave}
                    onCancel={onKeyCancel}
                />
            ) : null}
        </div>
    );
}

function resultText(result: RowResult): string {
    if (result.status === "running") return "Verifying…";
    if (result.status === "failed") return result.reason;
    return result.count === 1 ? "1 result" : `${result.count} results`;
}

interface KeyFormProps {
    readonly label: string;
    readonly value: string;
    readonly busy: boolean;
    readonly onChange: (value: string) => void;
    readonly onSave: () => void;
    readonly onCancel: () => void;
}

export function SearchProviderKeyForm({ label, value, busy, onChange, onSave, onCancel }: KeyFormProps) {
    return (
        <form
            className="search-provider-key"
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    onCancel();
                }
            }}
            onSubmit={(event) => {
                event.preventDefault();
                onSave();
            }}
        >
            <label className="search-provider-key-field">
                <span className="search-provider-key-label">{label} API key</span>
                <input
                    type="password"
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Stored in this Vera home's credential store."
                    aria-label={`${label} API key`}
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                />
            </label>
            <button type="submit" className="button button-primary" disabled={busy || value.trim() === ""}>Save</button>
            <button type="button" className="button" onClick={onCancel}>Cancel</button>
        </form>
    );
}

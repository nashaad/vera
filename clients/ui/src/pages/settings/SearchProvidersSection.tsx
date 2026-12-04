import { useCallback, useEffect, useState } from "react";

import "../../styles/search-providers.css";
import { WarningIcon } from "../../components/Icons.tsx";
import type {
    DesktopBridge,
    SearchProviderAction,
    SearchProviderChoice,
    SearchProviderRow,
    SearchProvidersState,
} from "../../protocol/bridge.ts";
import { availabilityLabel, canMove, keySourceLabel } from "./search-providers.ts";

const UNREADABLE = "The window could not read the search providers.";
const DISCONNECTED = "The window could not reach its shell.";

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

// The same configuration the terminal's /search-providers writes: keys in the home's credential store, order
// and enabled state in the extension's folder. Both clients read the same files, so either sees the other's change.
export function SearchProvidersSection() {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const [load, setLoad] = useState<LoadState>({ status: "loading" });
    const [token, setToken] = useState(0);
    const [busy, setBusy] = useState<string>();
    const [verifying, setVerifying] = useState<string>();
    const [notice, setNotice] = useState<{ readonly tone: "status" | "alert"; readonly text: string }>();
    const [keyEntry, setKeyEntry] = useState<KeyEntry>();
    const [keyValue, setKeyValue] = useState("");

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
        // An environment key is enough to connect; a missing one needs masked entry first.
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
        void run(
            entry.mode === "connect" ? { kind: "connect", id: entry.id, key } : { kind: "setKey", id: entry.id, key },
            entry.mode === "connect" ? `${entry.label} connected. Changes apply to the next search.` : "API key saved.",
        ).then((saved) => {
            if (saved) closeKeyEntry();
        });
    }

    async function verify(provider: SearchProviderRow): Promise<void> {
        if (bridge === undefined) return;
        setVerifying(provider.id);
        setNotice(undefined);
        try {
            const result = await bridge.verifySearchProvider(provider.id);
            if (result.ok) {
                const results = result.count === 1 ? "1 result" : `${result.count} results`;
                setNotice({ tone: "status", text: `Verified. ${results} returned.` });
            } else {
                setNotice({ tone: "alert", text: result.reason });
            }
        } catch {
            setNotice({ tone: "alert", text: DISCONNECTED });
        } finally {
            setVerifying(undefined);
        }
    }

    const state = load.status === "ready" ? load.state : undefined;
    const idle = busy === undefined && verifying === undefined;

    return (
        <>
            <h1>Search providers</h1>
            <p className="settings-lede">
                Vera searches with these services from top to bottom, skipping ones that are off or have no key.
                Changes apply to the next search, here and in the terminal. Verify runs one small real search,
                which may incur service charges.
            </p>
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
            {state === undefined ? null : (
                <>
                    <section className="provider-card search-provider-card" aria-label="Connected providers">
                        <h2>Connected</h2>
                        {state.providers.length === 0 ? (
                            <p className="search-provider-empty">No providers connected. A search fails until you connect one.</p>
                        ) : state.providers.map((provider, index) => (
                            <div className="search-provider-entry" role="group" aria-label={provider.label} key={provider.id}>
                                <div className="search-provider-row">
                                    <span className="provider-card-main">
                                        <span className="provider-card-name">{provider.label}</span>
                                        <span className="provider-card-label">{provider.enabled ? "Enabled" : "Disabled"}</span>
                                        <span className="provider-card-label" data-key-source={provider.keySource}>{keySourceLabel(provider)}</span>
                                        <span className="search-provider-position">Fallback {index + 1}</span>
                                    </span>
                                    <span className="search-provider-actions">
                                        <button
                                            type="button"
                                            className="button"
                                            disabled={!idle || !canMove(index, state.providers.length, "up")}
                                            onClick={() => void run({ kind: "move", id: provider.id, direction: "up" }, "Order saved. Changes apply to the next search.")}
                                        >Move up</button>
                                        <button
                                            type="button"
                                            className="button"
                                            disabled={!idle || !canMove(index, state.providers.length, "down")}
                                            onClick={() => void run({ kind: "move", id: provider.id, direction: "down" }, "Order saved. Changes apply to the next search.")}
                                        >Move down</button>
                                        <button
                                            type="button"
                                            className="button"
                                            disabled={!idle}
                                            onClick={() => void run(
                                                { kind: "enable", id: provider.id, enabled: !provider.enabled },
                                                "Saved. Changes apply to the next search.",
                                            )}
                                        >{provider.enabled ? "Disable" : "Enable"}</button>
                                        {provider.requiresKey ? (
                                            <button
                                                type="button"
                                                className="button"
                                                disabled={!idle}
                                                onClick={() => {
                                                    setKeyEntry(keyEntry?.mode === "set" && keyEntry.id === provider.id
                                                        ? undefined
                                                        : { mode: "set", id: provider.id, label: provider.label });
                                                    setKeyValue("");
                                                }}
                                            >Set key</button>
                                        ) : null}
                                        {provider.requiresKey ? (
                                            <button
                                                type="button"
                                                className="button"
                                                disabled={!idle}
                                                onClick={() => void run(
                                                    { kind: "removeKey", id: provider.id },
                                                    "Saved key removed. An exported environment key still applies.",
                                                )}
                                            >Remove key</button>
                                        ) : null}
                                        <button
                                            type="button"
                                            className="button"
                                            disabled={!idle}
                                            onClick={() => void verify(provider)}
                                        >{verifying === provider.id ? "Verifying…" : "Verify"}</button>
                                        {provider.removable ? (
                                            <button
                                                type="button"
                                                className="button"
                                                disabled={!idle}
                                                onClick={() => void run(
                                                    { kind: "remove", id: provider.id },
                                                    `${provider.label} removed. Its saved key is kept.`,
                                                )}
                                            >Remove</button>
                                        ) : null}
                                    </span>
                                </div>
                                {keyEntry?.mode === "set" && keyEntry.id === provider.id ? (
                                    <SearchProviderKeyForm
                                        label={provider.label}
                                        value={keyValue}
                                        busy={busy !== undefined}
                                        onChange={setKeyValue}
                                        onSave={saveKey}
                                        onCancel={closeKeyEntry}
                                    />
                                ) : null}
                            </div>
                        ))}
                    </section>
                    <section className="provider-card search-provider-card" aria-label="Add a provider">
                        <h2>Add a provider</h2>
                        {state.available.length === 0 ? (
                            <p className="search-provider-empty">Every loaded provider is connected.</p>
                        ) : state.available.map((provider) => (
                            <div className="search-provider-entry" role="group" aria-label={provider.label} key={provider.id}>
                                <div className="search-provider-row">
                                    <span className="provider-card-main">
                                        <span className="provider-card-name">{provider.label}</span>
                                        <span className="provider-card-label">{availabilityLabel(provider)}</span>
                                    </span>
                                    <span className="search-provider-actions">
                                        {keyEntry?.mode === "connect" && keyEntry.id === provider.id ? null : (
                                            <button
                                                type="button"
                                                className="button"
                                                disabled={!idle}
                                                onClick={() => startConnect(provider)}
                                            >Connect</button>
                                        )}
                                    </span>
                                </div>
                                {keyEntry?.mode === "connect" && keyEntry.id === provider.id ? (
                                    <SearchProviderKeyForm
                                        label={provider.label}
                                        value={keyValue}
                                        busy={busy !== undefined}
                                        onChange={setKeyValue}
                                        onSave={saveKey}
                                        onCancel={closeKeyEntry}
                                    />
                                ) : null}
                            </div>
                        ))}
                    </section>
                </>
            )}
        </>
    );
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
            onSubmit={(event) => {
                event.preventDefault();
                onSave();
            }}
        >
            <label className="search-provider-key-field">
                <span>{label} API key</span>
                <input
                    type="password"
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`${label} API key`}
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            onCancel();
                        }
                    }}
                />
            </label>
            <button type="submit" className="button button-primary" disabled={busy || value.trim() === ""}>Save</button>
            <button type="button" className="button" onClick={onCancel}>Cancel</button>
            <p className="search-provider-key-hint">Stored in this Vera home's credential store.</p>
        </form>
    );
}

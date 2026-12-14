import { useCallback, useEffect, useState } from "react";

import "../../styles/provider-cards.css";
import { WarningIcon } from "../../components/Icons.tsx";
import type { ModelSettings } from "../../models/settings.ts";
import type { DesktopBridge, ProviderStatus } from "../../protocol/bridge.ts";
import { parseModelSettings } from "../../models/settings.ts";
import { ProviderCards } from "./ProviderCards.tsx";
import { ProviderWizard } from "./ProviderWizard.tsx";
import { takeRequestedProviderWizard } from "./requestedProvider.ts";
import { SettingRow } from "./SettingRow.tsx";

const UNREADABLE = "The host did not list its models.";

interface ReadyState {
    readonly settings: ModelSettings;
    readonly providers: readonly ProviderStatus[];
}

type LoadState =
    | { readonly status: "loading" }
    | { readonly status: "failed"; readonly reason: string }
    | { readonly status: "ready"; readonly data: ReadyState };

export function ProvidersSection() {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const [state, setState] = useState<LoadState>({ status: "loading" });
    const [token, setToken] = useState(0);
    const [wizard, setWizard] = useState<{ readonly provider?: ProviderStatus; readonly initialProvider?: string; readonly custom: boolean; readonly replace: boolean } | undefined>();

    useEffect(() => {
        if (bridge === undefined) return;
        let live = true;
        void Promise.all([bridge.readModelSettings(), bridge.listProviders()]).then(
            ([modelResult, providerResult]) => {
                if (!live) return;
                if (!modelResult.ok) {
                    setState({ status: "failed", reason: modelResult.reason });
                    return;
                }
                if (!providerResult.ok) {
                    setState({ status: "failed", reason: providerResult.reason });
                    return;
                }
                const settings = parseModelSettings(modelResult.settings);
                if (settings === undefined) {
                    setState({ status: "failed", reason: UNREADABLE });
                    return;
                }
                const providers = providerResult.providers;
                setState({ status: "ready", data: { settings, providers } });
            },
            () => {
                if (live) setState({ status: "failed", reason: UNREADABLE });
            },
        );
        return () => {
            live = false;
        };
    }, [bridge, token]);

    useEffect(() => {
        if (state.status !== "ready") return;
        const id = takeRequestedProviderWizard();
        if (id === undefined) return;
        const provider = state.data.providers.find((candidate) => candidate.id === id);
        setWizard(provider === undefined ? { initialProvider: id, custom: false, replace: false } : { provider, custom: false, replace: false });
    }, [state]);

    const reload = useCallback(() => {
        setState((current) => current.status === "ready" ? current : { status: "loading" });
        setToken((value) => value + 1);
    }, []);
    const closeWizard = useCallback(() => {
        setWizard(undefined);
        reload();
    }, [reload]);
    const modelCounts = new Map<string, number>();
    if (state.status === "ready") {
        for (const entry of state.data.settings.catalog) modelCounts.set(entry.provider, (modelCounts.get(entry.provider) ?? 0) + 1);
    }

    return (
        <>
            <h1>Providers</h1>
            {bridge === undefined ? <p className="provider-empty">This window has no host bridge.</p> : null}
            {bridge !== undefined && state.status === "loading" ? <p className="provider-empty">Reading providers…</p> : null}
            {state.status === "failed" ? (
                <div className="provider-failure">
                    <WarningIcon className="provider-failure-icon" />
                    <span>{state.reason}</span>
                    <button type="button" className="button" onClick={reload}>Try again</button>
                </div>
            ) : null}
            {state.status === "ready" && bridge !== undefined ? (
                <ProviderCards
                    bridge={bridge}
                    providers={state.data.providers}
                    refreshableProviders={state.data.settings.refreshableProviders}
                    runningProvider={state.data.settings.provider}
                    modelCounts={modelCounts}
                    onConnect={(provider) => setWizard({ provider, custom: false, replace: false })}
                    onCustom={() => setWizard({ custom: true, replace: false })}
                    onReload={reload}
                />
            ) : null}
            <h2 className="settings-sec">Fallback</h2>
            <SettingRow id="providers.fallback" name="Fall back after failures" description="Not available in this window." />
            {wizard !== undefined ? (
                <ProviderWizard
                    onClose={closeWizard}
                    {...(wizard.provider === undefined ? {} : { initialProviderStatus: wizard.provider })}
                    {...(wizard.initialProvider === undefined ? {} : { initialProvider: wizard.initialProvider })}
                    initialCustom={wizard.custom}
                    initialReplace={wizard.replace}
                />
            ) : null}
        </>
    );
}

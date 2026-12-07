import { useState, useSyncExternalStore } from "react";

import type { ModelEntry, ModelSettings } from "../../models/settings.ts";
import { useDraftModels } from "../../models/useDraftModels.ts";
import { ModelsBrowser } from "../../models/browser/ModelsBrowser.tsx";
import { markSetupConfigured, modelBrowserOrigin, queueModelPick, settingsModelTarget, subscribeModelBrowser, takeModelBrowserOpening } from "../../models/browser/navigation.ts";
import { useRouter } from "../router.tsx";
import type { DesktopBridge, ProviderStatus } from "../../protocol/bridge.ts";
import "../../styles/provider-cards.css";
import "../../styles/model-settings-section.css";

interface ModelsSectionProps {
    readonly onProviders: () => void;
    readonly visible?: boolean;
}

export function modelRows(settings: ModelSettings, providers: readonly ProviderStatus[], search: string): readonly ModelEntry[] {
    const ids = new Set(providers.filter((provider) => provider.connected).map((provider) => provider.id));
    const all = new Map<string, ModelEntry>();
    for (const entry of settings.shortlist) if (ids.has(entry.provider)) all.set(`${entry.provider}/${entry.model}`, entry);
    for (const entry of settings.catalog) {
        const key = `${entry.provider}/${entry.model}`;
        if (ids.has(entry.provider) && !all.has(key)) all.set(key, entry);
    }
    const ordered: ModelEntry[] = [];
    const seen = new Set<string>();
    for (const entry of settings.shortlist) {
        const key = `${entry.provider}/${entry.model}`;
        const found = all.get(key);
        if (found !== undefined && !seen.has(key)) {
            seen.add(key);
            ordered.push(found);
        }
    }
    for (const [key, entry] of all) {
        if (seen.has(key)) continue;
        seen.add(key);
        ordered.push(entry);
    }
    const normalized = search.trim().toLocaleLowerCase();
    const providerNames = new Map(providers.map((provider) => [provider.id, provider.name]));
    return normalized === "" ? ordered : ordered.filter((entry) => {
        const provider = providerNames.get(entry.provider) ?? entry.provider;
        return `${entry.label} ${entry.model} ${provider}`.toLocaleLowerCase().includes(normalized);
    });
}

export function ModelsEmptyState({ onProviders }: ModelsSectionProps) {
    return <p className="model-settings-empty"><button type="button" onClick={onProviders}>Connect a provider</button> to choose its models.</p>;
}

export function ModelsSection({ visible = true }: ModelsSectionProps) {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const origin = useSyncExternalStore(subscribeModelBrowser, modelBrowserOrigin, modelBrowserOrigin);
    if (bridge === undefined) return <p>The host did not list its models.</p>;
    return visible ? <SettingsModelsBrowser bridge={bridge} origin={origin} /> : null;
}

function SettingsModelsBrowser({ bridge, origin: remembered }: { readonly bridge: DesktopBridge; readonly origin: ReturnType<typeof modelBrowserOrigin> }) {
    const { navigate, workbench } = useRouter();
    const [opening] = useState(takeModelBrowserOpening);
    const target = settingsModelTarget(workbench.router);
    const origin = opening === undefined ? { ...remembered, route: target.route, choice: target.choice, tab: "All models" as const, setupRequestId: undefined } : { ...remembered, route: opening.route, choice: remembered.choice ?? opening.choice };
    const { controls } = useDraftModels(bridge, origin.route.kind === "session" ? origin.route.workspace : origin.route.folder, true, true);
    return <ModelsBrowser key={`${origin.route.kind}:${origin.route.kind === "session" ? origin.route.agentId : origin.route.folder ?? ""}:${origin.tab}:${origin.setupRequestId ?? ""}:${origin.provider ?? ""}`} initialTab={origin.tab} initialProvider={origin.provider} onSubagentsChanged={origin.setupRequestId === undefined ? undefined : () => {
        markSetupConfigured(origin.setupRequestId!);
    }} controls={{
        ...controls,
        choice: origin.choice,
        actions: {
            ...controls.actions,
            pick: (choice) => {
                queueModelPick(origin.route, choice);
                if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                navigate(origin.route);
            },
        },
    }} />;
}

import { useEffect, useMemo, useRef, useState } from "react";

import { ProviderWizard } from "../../pages/settings/ProviderWizard.tsx";
import { ChevronDownIcon, SearchIcon } from "../../components/Icons.tsx";
import { allModels, matchesQuery } from "../catalog.ts";
import type { ModelControls, ProbeOutcome } from "../controls.ts";
import type { ProviderStatus } from "../../protocol/bridge.ts";
import { MODELS_REFRESH_OWNER, REFRESH_RUNNING_NOTICE, beginCatalogRefresh, clearCatalogRefresh, endCatalogRefresh, modelsRefreshedNotice, refreshCatalogs, refreshFailureNotice, refreshTargets, refreshedModelCount, registerCatalogReload, reloadCatalogPages, sameCatalogRefreshOwner, updateCatalogRefresh, useCatalogRefresh } from "../catalog-refresh.ts";
import { setFavoriteEntry, useFavoriteEntries } from "../favorites.ts";
import type { ModelEntry } from "../settings.ts";
import { DefaultsTab } from "./DefaultsTab.tsx";
import { HelpTab } from "./HelpTab.tsx";
import { ModelDetail } from "./ModelDetail.tsx";
import { ModelList } from "./ModelList.tsx";
import { providerLabel } from "../menuRows.ts";
import {
    ANY_PROVIDER,
    BROWSER_TABS,
    TAB_NOTES,
    type BrowserTab,
    entryKey,
    fromProvider,
    modelCountText,
    pickSelection,
    providerOrder,
    tabRows,
} from "./rows.ts";

export interface ModelsBrowserProps {
    readonly controls: ModelControls;
    readonly initialTab?: BrowserTab;
    readonly initialProvider?: string;
    readonly onSubagentsChanged?: () => void;
}

const NO_FAVORITES = "You have no favorites. Star a model under All models.";
const NO_MATCH = "No model clears that filter.";

interface ProbeResult {
    readonly key: string;
    readonly outcome: ProbeOutcome;
}

interface RefreshNotice {
    readonly text: string;
    readonly tone: "status" | "alert";
}

export function ModelsBrowser({ controls, initialTab = "All models", initialProvider, onSubagentsChanged }: ModelsBrowserProps) {
    const [connecting, setConnecting] = useState(false);
    const [tab, setTab] = useState<BrowserTab>(initialTab);
    const [query, setQuery] = useState("");
    const [hideNotOffered, setHideNotOffered] = useState(false);
    const [provider, setProvider] = useState<string>(initialProvider ?? ANY_PROVIDER);
    const [selectedKey, setSelectedKey] = useState<string | undefined>(undefined);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [probing, setProbing] = useState<string | undefined>(undefined);
    const [probed, setProbed] = useState<ProbeResult | undefined>(undefined);
    const [problem, setProblem] = useState<string | undefined>(undefined);
    const [catalogProviders, setCatalogProviders] = useState<readonly ProviderStatus[]>([]);
    const [refreshRefusal, setRefreshRefusal] = useState<string | undefined>(undefined);
    const [refreshFromPanel, setRefreshFromPanel] = useState(false);
    const [providerProblem, setProviderProblem] = useState<RefreshNotice | undefined>(undefined);
    const refreshState = useCatalogRefresh(controls.catalogBridge);
    const ownedRefresh = sameCatalogRefreshOwner(refreshState.owner, MODELS_REFRESH_OWNER) ? refreshState : undefined;
    const refreshing = ownedRefresh?.running === true;
    const reloadRef = useRef(controls.reloadCatalog);
    reloadRef.current = controls.reloadCatalog;
    const { settings, enabled, choice, actions } = controls;
    const favorites = useFavoriteEntries(settings);
    const liveSettings = settings === undefined || favorites === settings.shortlist ? settings : { ...settings, shortlist: favorites };
    const refreshable = liveSettings?.refreshableProviders;

    useEffect(() => {
        let live = true;
        void controls.catalogBridge.listProviders().then((result) => {
            if (!live) return;
            if (result.ok) setCatalogProviders(result.providers);
            else setProviderProblem({ tone: "alert", text: result.reason });
        }, () => {
            if (live) setProviderProblem({ tone: "alert", text: "The host did not list its providers." });
        });
        return () => { live = false; };
    }, [controls.catalogBridge, liveSettings?.providers, refreshable]);

    useEffect(() => {
        if (!refreshState.running) setRefreshRefusal(undefined);
    }, [refreshState.running]);

    useEffect(() => () => {
        clearCatalogRefresh(controls.catalogBridge, MODELS_REFRESH_OWNER, false);
    }, [controls.catalogBridge]);

    useEffect(() => registerCatalogReload(controls.catalogBridge, () => reloadRef.current()), [controls.catalogBridge]);

    const everything = useMemo(() => (liveSettings === undefined ? [] : allModels(liveSettings)), [liveSettings]);
    const pinned = useMemo(
        () => new Set(favorites.map(entryKey)),
        [favorites],
    );
    const providers = useMemo(() => (liveSettings === undefined ? [] : providerOrder(liveSettings)), [liveSettings]);
    const refreshTargetsAll = useMemo(() => refreshTargets(catalogProviders, refreshable), [catalogProviders, refreshable]);
    const pool = useMemo(() => (liveSettings === undefined ? [] : tabRows(tab, liveSettings)), [liveSettings, tab]);
    // A provider that left the catalog falls back to Any rather than emptying the list.
    const shownProvider = providers.includes(provider) ? provider : ANY_PROVIDER;
    const rows = useMemo(
        () => fromProvider(pool, shownProvider).filter((entry) => matchesQuery(entry, query) && (!hideNotOffered || entry.available)),
        [pool, shownProvider, query, hideNotOffered],
    );
    const selected = pickSelection(rows, selectedKey, choice);
    const notOffered = pool.filter((entry) => !entry.available).length;
    const unfiltered = query === "" && shownProvider === ANY_PROVIDER && !hideNotOffered;
    const totalText = modelCountText(pool.length, notOffered);
    const selectedId = selected === undefined ? undefined : entryKey(selected);
    const probeOutcome = probed !== undefined && probed.key === selectedId ? probed.outcome : undefined;

    const pin = async (entry: ModelEntry, on: boolean) => {
        setProblem(undefined);
        setFavoriteEntry(entry, on);
        const reason = await actions.shortlist({ provider: entry.provider, model: entry.model }, on);
        if (reason !== undefined) {
            setFavoriteEntry(entry, !on);
            setProblem(reason);
        }
    };

    const probe = async (entry: ModelEntry) => {
        const key = entryKey(entry);
        setProbing(key);
        setProbed(undefined);
        const outcome = await actions.probe({ provider: entry.provider, model: entry.model });
        setProbing(undefined);
        setProbed({ key, outcome });
    };

    const refresh = async (targets: readonly ProviderStatus[], fromPanel: boolean): Promise<void> => {
        if (targets.length === 0) return;
        setRefreshFromPanel(fromPanel);
        const owner = MODELS_REFRESH_OWNER;
        const initial = targets.length === 1 ? `Refreshing ${targets[0]!.name} models…` : "Refreshing models…";
        if (!beginCatalogRefresh(controls.catalogBridge, owner, initial)) {
            setRefreshRefusal(REFRESH_RUNNING_NOTICE);
            return;
        }
        setRefreshRefusal(undefined);
        const counts = new Map<string, number | undefined>();
        const trackedBridge = {
            refreshCatalog: async (id: string, workspace?: string) => {
                const result = await controls.catalogBridge.refreshCatalog(id, workspace);
                if (result.ok) counts.set(id, refreshedModelCount(result.settings, [id]));
                return result;
            },
        };
        try {
            const result = await refreshCatalogs(
                trackedBridge,
                targets,
                controls.workspace,
                () => reloadCatalogPages(controls.catalogBridge),
                (name) => updateCatalogRefresh(controls.catalogBridge, owner, `Refreshing ${name} models…`),
            );
            if (result.failures.length > 0) {
                endCatalogRefresh(controls.catalogBridge, { tone: "alert", text: refreshFailureNotice(result.succeeded, result.failures) });
            } else {
                const values = targets.map((provider) => counts.get(provider.id));
                const total = values.every((value): value is number => value !== undefined)
                    ? values.reduce((sum, value) => sum + value, 0)
                    : undefined;
                endCatalogRefresh(controls.catalogBridge, { tone: "status", text: modelsRefreshedNotice(total) });
            }
        } catch {
            endCatalogRefresh(controls.catalogBridge, { tone: "alert", text: "The host is not connected." });
        }
    };

    const pick = (entry: ModelEntry) => {
        actions.pick({ provider: entry.provider, model: entry.model });
    };

    // A click selects and, when the panel is hidden by a narrow section, opens the details popover.
    const select = (entry: ModelEntry) => {
        setSelectedKey(entryKey(entry));
        setDetailsOpen(true);
    };
    // Arrow keys move the selection without opening the popover over the list.
    const selectOnly = (entry: ModelEntry) => {
        setSelectedKey(entryKey(entry));
    };

    const providerName = (provider: string): string => (liveSettings === undefined ? provider : providerLabel(liveSettings, provider));
    const showsList = tab === "Favorites" || tab === "All models";
    const notes = [problem, controls.note].filter((text): text is string => text !== undefined);
    const refreshStatus = refreshRefusal !== undefined
        ? { tone: "status" as const, text: refreshRefusal }
        : ownedRefresh?.notice ?? providerProblem;

    return (
        <section className="models-settings-browser" aria-label="Models">
            <div className="models-settings-content">
                <div className="sheet-head">
                    <h2 className="models-title">Models</h2>
                    <div className="models-head-actions">
                        <button type="button" className="button" onClick={() => setConnecting(true)}>+ Add provider</button>
                    </div>
                </div>

                <div className="models-tabs" role="tablist">
                    {BROWSER_TABS.map((name) => (
                        <button
                            key={name}
                            type="button"
                            role="tab"
                            className="models-tab"
                            aria-selected={name === tab}
                            data-on={name === tab}
                            onClick={() => setTab(name)}
                        >
                            {name}
                            {name === "Favorites" && liveSettings !== undefined && (
                                <span className="models-tab-count">{favorites.length}</span>
                            )}
                            {name === "All models" && liveSettings !== undefined && (
                                <span className="models-tab-count" title={modelCountText(everything.length, everything.filter((entry) => !entry.available).length)}>{everything.length}</span>
                            )}
                        </button>
                    ))}
                    <span className="models-tab-note">{TAB_NOTES[tab]}</span>
                </div>

                <div className="sheet-body">
                    {tab === "Help" && <HelpTab />}
                    {tab !== "Help" && liveSettings === undefined && (
                        <div className="models-empty">Vera has not listed its models yet.</div>
                    )}
                    {tab === "Defaults" && liveSettings !== undefined && <DefaultsTab controls={controls} settings={liveSettings} onSubagentsChanged={onSubagentsChanged} />}
                    {showsList && liveSettings !== undefined && (
                        <>
                            <div className="models-toolbar">
                                <label className="search-field models-search">
                                    <SearchIcon />
                                    <input
                                        type="search"
                                        placeholder="Search models"
                                        value={query}
                                        onChange={(event) => setQuery(event.target.value)}
                                    />
                                </label>
                                <label className="models-provider">
                                    <span className="models-select">
                                        <select aria-label="Provider" value={shownProvider} onChange={(event) => setProvider(event.target.value)}>
                                            <option value={ANY_PROVIDER}>Any provider</option>
                                            {providers.map((name) => (
                                                <option key={name} value={name}>
                                                    {`${providerName(name)} (${fromProvider(pool, name).length})`}
                                                </option>
                                            ))}
                                        </select>
                                        <ChevronDownIcon className="models-select-chevron" />
                                    </span>
                                </label>
                                {refreshTargetsAll.length === 0 ? null : (
                                    <button
                                        type="button"
                                        className="button models-refresh"
                                        disabled={refreshing}
                                        onClick={() => { void refresh(refreshTargetsAll, false); }}
                                    >
                                        Refresh all
                                    </button>
                                )}
                                <label className="models-check">
                                    <input type="checkbox" checked={hideNotOffered} onChange={(event) => setHideNotOffered(event.currentTarget.checked)} />
                                    Hide not offered
                                </label>
                            </div>
                            {refreshStatus === undefined ? null : (
                                <p className="models-refresh-status" role={refreshStatus.tone}>{refreshStatus.text}</p>
                            )}
                            <div className="models-split">
                                <div className="models-list-column">
                                    <ModelList
                                        rows={rows}
                                        empty={tab === "Favorites" && pool.length === 0 ? NO_FAVORITES : NO_MATCH}
                                        selectedKey={selectedId}
                                        choice={choice}
                                        pinned={pinned}
                                        enabled={enabled}
                                        providerName={providerName}
                                        onSelect={selectOnly}
                                        onOpen={select}
                                        onPick={pick}
                                        onPin={(entry, on) => void pin(entry, on)}
                                    />
                                    <div className="models-list-footer">
                                        <span>{unfiltered ? totalText : `Showing ${rows.length} of ${totalText}`}</span>
                                        <span>Click: info · Double-click or Enter: use in chat</span>
                                    </div>
                                </div>
                                <ModelDetail
                                    entry={selected}
                                    open={detailsOpen}
                                    onClose={() => setDetailsOpen(false)}
                                    escapeCloses={!connecting}
                                    pinned={selected !== undefined && pinned.has(entryKey(selected))}
                                    enabled={enabled}
                                    providerName={providerName}
                                    probing={selectedId !== undefined && probing === selectedId}
                                    probeBusy={probing !== undefined}
                                    probeResult={probeOutcome}
                                    refreshNotice={refreshFromPanel ? refreshStatus : undefined}
                                    canRefresh={selected !== undefined && refreshTargetsAll.some((target) => target.id === selected.provider)}
                                    refreshing={refreshing}
                                    onPick={pick}
                                    onPin={(entry, on) => void pin(entry, on)}
                                    onProbe={(entry) => void probe(entry)}
                                    onRefresh={(entry) => {
                                        const target = refreshTargetsAll.find((candidate) => candidate.id === entry.provider);
                                        if (target !== undefined) void refresh([target], true);
                                    }}
                                />
                            </div>
                        </>
                    )}
                </div>

                {notes.length > 0 && (
                    <div className="sheet-note">
                        {notes.map((text) => (
                            <div key={text}>{text}</div>
                        ))}
                    </div>
                )}
            </div>
            {connecting ? <ProviderWizard onClose={() => setConnecting(false)} /> : null}
        </section>
    );
}

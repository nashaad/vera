import { useMemo, useRef, useState } from "react";

import { ProviderWizard } from "../../pages/settings/ProviderWizard.tsx";
import { ChevronDownIcon, SearchIcon } from "../../components/Icons.tsx";
import { allModels, matchesQuery, shortModelName } from "../catalog.ts";
import type { ModelControls, ProbeOutcome } from "../controls.ts";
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
    readonly hasTargetChat?: boolean;
    readonly chatTitle?: string;
    readonly initialProvider?: string;
    readonly onSubagentsChanged?: () => void;
}

const NO_FAVORITES = "You have no favorites. Star a model under All models.";
const NO_MATCH = "No model clears that filter.";

interface ProbeResult {
    readonly key: string;
    readonly outcome: ProbeOutcome;
}

export function ModelsBrowser({ controls, initialTab = "All models", initialProvider, hasTargetChat = false, chatTitle, onSubagentsChanged }: ModelsBrowserProps) {
    const [connecting, setConnecting] = useState(false);
    const [tab, setTab] = useState<BrowserTab>(initialTab);
    const [query, setQuery] = useState("");
    const [hideNotOffered, setHideNotOffered] = useState(false);
    const [provider, setProvider] = useState<string>(initialProvider ?? ANY_PROVIDER);
    const [selectedKey, setSelectedKey] = useState<string | undefined>(undefined);
    const [probing, setProbing] = useState<string | undefined>(undefined);
    const [probed, setProbed] = useState<ProbeResult | undefined>(undefined);
    const [problem, setProblem] = useState<string | undefined>(undefined);
    const splitRef = useRef<HTMLDivElement>(null);
    const detailRef = useRef<HTMLElement>(null);
    const { settings, enabled, choice, actions } = controls;
    const favorites = useFavoriteEntries(settings);
    const liveSettings = settings === undefined || favorites === settings.shortlist ? settings : { ...settings, shortlist: favorites };

    const everything = useMemo(() => (liveSettings === undefined ? [] : allModels(liveSettings)), [liveSettings]);
    const pinned = useMemo(
        () => new Set(favorites.map(entryKey)),
        [favorites],
    );
    const providers = useMemo(() => (liveSettings === undefined ? [] : providerOrder(liveSettings)), [liveSettings]);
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

    const pick = (entry: ModelEntry) => {
        actions.pick({ provider: entry.provider, model: entry.model });
    };

    // Stacked, the panel sits below the list; selecting a row brings it into view. Side by side it is already there.
    const select = (entry: ModelEntry) => {
        setSelectedKey(entryKey(entry));
        if (splitRef.current === null || typeof getComputedStyle !== "function" || getComputedStyle(splitRef.current).flexDirection !== "column") return;
        requestAnimationFrame(() => {
            if (typeof detailRef.current?.scrollIntoView === "function") detailRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
    };

    const providerName = (provider: string): string => (liveSettings === undefined ? provider : providerLabel(liveSettings, provider));
    // With no chat of its own the header names the default the composer runs on.
    const defaultName = liveSettings === undefined || liveSettings.model === ""
        ? "no model yet"
        : shortModelName(liveSettings, { provider: liveSettings.provider, model: liveSettings.model });
    const chatName = choice === undefined
        ? defaultName
        : liveSettings === undefined ? choice.model : shortModelName(liveSettings, choice);
    const showsList = tab === "Favorites" || tab === "All models";
    const notes = [problem, controls.note].filter((text): text is string => text !== undefined);

    return (
        <section className="models-settings-browser" aria-label="Models">
            <div className="models-settings-content">
                <div className="sheet-head">
                    <div className="models-head-main">
                        <h2 className="models-title">Models</h2>
                        <p className="models-target">
                            {hasTargetChat && chatTitle !== undefined
                                ? <>
                                    <span className="models-target-lead">Changes apply to chat </span>
                                    <strong className="models-target-chat" title={chatTitle}>{chatTitle}</strong>
                                    <span className="models-target-now"> · now on <strong>{chatName}</strong></span>
                                </>
                                : <span className="models-target-plain">Changes apply to new chats · now on <strong>{chatName}</strong></span>}
                        </p>
                    </div>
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
                                <label className="models-search">
                                    <SearchIcon />
                                    <input
                                        type="search"
                                        placeholder="Search models"
                                        value={query}
                                        onChange={(event) => setQuery(event.target.value)}
                                    />
                                </label>
                                <label className="models-cutoff">
                                    Provider
                                    <span className="models-select">
                                        <select value={shownProvider} onChange={(event) => setProvider(event.target.value)}>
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
                                <label className="models-cutoff">
                                    <input type="checkbox" checked={hideNotOffered} onChange={(event) => setHideNotOffered(event.currentTarget.checked)} />
                                    Hide not offered
                                </label>
                            </div>
                            <div className="models-split" ref={splitRef}>
                                <div className="models-list-column">
                                    <ModelList
                                        rows={rows}
                                        empty={tab === "Favorites" && pool.length === 0 ? NO_FAVORITES : NO_MATCH}
                                        selectedKey={selectedId}
                                        choice={choice}
                                        pinned={pinned}
                                        enabled={enabled}
                                        providerName={providerName}
                                        onSelect={select}
                                        onPick={pick}
                                        onPin={(entry, on) => void pin(entry, on)}
                                    />
                                    <div className="models-list-footer">
                                        <span>{unfiltered ? totalText : `Showing ${rows.length} of ${totalText}`}</span>
                                        <span>Click: info · Double-click or Enter: use in chat</span>
                                    </div>
                                </div>
                                <ModelDetail
                                    detailRef={detailRef}
                                    entry={selected}
                                    pinned={selected !== undefined && pinned.has(entryKey(selected))}
                                    enabled={enabled}
                                    providerName={providerName}
                                    probing={selectedId !== undefined && probing === selectedId}
                                    probeBusy={probing !== undefined}
                                    probeResult={probeOutcome}
                                    onPick={pick}
                                    onPin={(entry, on) => void pin(entry, on)}
                                    onProbe={(entry) => void probe(entry)}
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

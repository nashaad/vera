import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DISCOVER_CHANNEL, parseDiscoverMessage } from "../../../../extensions/discover/messages.ts";
import { freshRequestId } from "../composer/requests.ts";
import { showTarget } from "../commands/show-target.ts";
import { useRouter } from "../pages/router.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { discoverModels, discoverProviderChoice, discoverProviderOrder } from "../models/discover.ts";
import { useNewChatModel } from "../composer/newChatModel.ts";
import { switchSessionModelCommand } from "../models/commands.ts";
import { parseModelSettings, type ModelChoice, type ModelEntry, type ModelSettings } from "../models/settings.ts";
import type { ServedPagesAnswer, ProviderStatus } from "../protocol/bridge.ts";
import { activeSession, sessionForPlacement, useActiveSession } from "../session/activeSession.ts";
import { requestProviderWizard } from "../pages/settings/requestedProvider.ts";
import { discoverThemeKey } from "./discoverTheme.ts";
import { addToChatStatus, addToChatTarget } from "./add-to-chat.ts";
import { useDefaultAction } from "../overlays/useDefaultAction.ts";
import "../styles/discover.css";

interface Props {
    readonly pageServer: ServedPagesAnswer;
    readonly round: number;
    readonly visible: boolean;
    readonly suspended?: boolean;
}

interface PendingSwitch {
    readonly id: string;
    readonly agentId: string;
    readonly before: ModelChoice;
    readonly name: string;
    readonly undo: boolean;
    readonly target: ModelChoice;
    readonly waitsForTurn?: boolean;
}

const PAGE_PATH = "x/vera.discover/discover/api/view";

function DiscoverConfirmation({ label, provider, disabled, onConfirm, onDismiss }: {
    readonly label: string;
    readonly provider: string;
    readonly disabled: boolean;
    readonly onConfirm: () => void;
    readonly onDismiss: () => void;
}) {
    const confirmation = useRef<HTMLDivElement>(null);
    useDefaultAction(confirmation, !disabled);
    return <div ref={confirmation} className="discover-confirm" role="dialog" aria-label="Confirm model switch">
        <div className="discover-confirm-head"><span className="discover-kicker">From Discover</span><p>Use <strong>{label}</strong> in this chat?</p></div>
        <p className="discover-confirm-detail">Runs through {provider}. Vera checked this model on this device. Your defaults and other chats stay as they are.</p>
        <div className="discover-confirm-actions">
            <button type="button" className="button button-primary" data-default-action disabled={disabled} onClick={onConfirm}>Use in this chat</button>
            <button type="button" className="button" onClick={onDismiss}>Not now</button>
        </div>
    </div>;
}

export function DiscoverFrame({ pageServer, round, visible, suspended = false }: Props) {
    const frame = useRef<HTMLIFrameElement>(null);
    const router = useRouter();
    const { run, layout } = useWorkbench();
    const rightPane = layout.locations.rightPane;
    const session = useActiveSession();
    const newChat = useNewChatModel();
    const [providers, setProviders] = useState<readonly ProviderStatus[]>([]);
    const [fallback, setFallback] = useState<ModelSettings | undefined>();
    const [availabilityReady, setAvailabilityReady] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [selected, setSelected] = useState<string | undefined>();
    const [selectedFeedProvider, setSelectedFeedProvider] = useState<string | undefined>();
    const [chosenProvider, setChosenProvider] = useState<string | undefined>();
    const [confirm, setConfirm] = useState<{ readonly entry: ModelEntry; readonly agentId: string } | undefined>();
    const [stripExpanded, setStripExpanded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | undefined>();
    const [pending, setPending] = useState<PendingSwitch | undefined>();
    const [undo, setUndo] = useState<PendingSwitch | undefined>();
    const [themeKey, setThemeKey] = useState(() => typeof document === "undefined" ? "" : discoverThemeKey(document.documentElement));
    const placedSession = sessionForPlacement(router.route, session, rightPane);
    const settings = placedSession?.watch.models?.settings ?? fallback;
    const available = useMemo(() => discoverModels(settings, providers), [settings, providers]);
    const matches = discoverProviderOrder(
        available.filter((entry) => entry.model === selected),
        providers.map((provider) => provider.id),
    );
    const currentProvider = settings?.provider ?? available.find((entry) => entry.model === settings?.model)?.provider;
    const chosen = chosenProvider !== undefined && matches.some((entry) => entry.provider === chosenProvider)
        ? chosenProvider
        : discoverProviderChoice(matches, currentProvider, providers.map((provider) => provider.id));
    const match = matches.find((entry) => entry.provider === chosen);
    const unconnected = settings?.catalog.find((entry) => entry.model === selected);
    const providerName = (id: string): string => providers.find((provider) => provider.id === id)?.name ?? id;
    const bridge = window.veraDesktop;

    useEffect(() => {
        const update = (): void => setThemeKey(discoverThemeKey(document.documentElement));
        update();
        const observer = new MutationObserver(update);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-theme", "data-color-scheme"] });
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (bridge === undefined) return;
        let live = true;
        void Promise.all([bridge.readModelSettings(), bridge.listProviders()]).then(([models, statuses]) => {
            if (!live) return;
            const parsed = models.ok ? parseModelSettings(models.settings) : undefined;
            if (parsed !== undefined) setFallback(parsed);
            if (statuses.ok) setProviders(statuses.providers);
            setAvailabilityReady(parsed !== undefined && statuses.ok);
            if (parsed === undefined || !statuses.ok) setError("Could not load model availability.");
        }).catch(() => { if (live) setError("Could not load model availability."); });
        return () => { live = false; };
    }, [bridge]);

    useEffect(() => {
        setLoaded(false);
        setSelected(undefined);
        setSelectedFeedProvider(undefined);
    }, [pageServer.url, round, themeKey]);

    useEffect(() => {
        if (!loaded || !availabilityReady || !visible || suspended) return;
        frame.current?.contentWindow?.postMessage({
            channel: DISCOVER_CHANNEL,
            type: "model-list",
            models: available.map((entry) => ({
                model: entry.model,
                provider: entry.provider,
                providerName: providerName(entry.provider),
            })),
        }, "*");
    }, [loaded, availabilityReady, visible, suspended, available, providers]);

    useEffect(() => {
        setChosenProvider(undefined);
    }, [selected]);

    useEffect(() => {
        const receive = (event: MessageEvent): void => {
            if (suspended || event.source !== frame.current?.contentWindow || event.origin !== "null") return;
            const message = parseDiscoverMessage(event.data);
            if (message === undefined) return;
            if (message.type === "open-post") { void bridge?.openExternalUrl(message.url); return; }
            if (message.type === "post") {
                setStripExpanded(false);
                return;
            }
            if (message.type === "pick") { setStripExpanded(true); return; }
            setSelected(message.model);
            if (message.type === "select") setSelectedFeedProvider(message.provider);
            if (message.type === "add-to-chat") {
                const entries = available.filter((candidate) => candidate.model === message.model);
                const provider = discoverProviderChoice(entries, currentProvider, providers.map((item) => item.id));
                const entry = entries.find((candidate) => candidate.provider === provider);
                if (entry === undefined) return;
                const target = addToChatTarget(router.route, activeSession(), newChat, rightPane);
                if (target.kind === "session") setConfirm({ entry, agentId: target.session.agentId });
                else if (target.kind === "new-chat") target.newChat.pick({ provider: entry.provider, model: entry.model });
            }
        };
        window.addEventListener("message", receive);
        return () => window.removeEventListener("message", receive);
    }, [suspended, available, settings, bridge, providers, newChat, router.route, rightPane]);

    useEffect(() => {
        if (pending === undefined || session?.agentId !== pending.agentId) return;
        if (session.watch.modelRefused?.requestId === pending.id) {
            setPending(undefined);
            setError("The host could not switch this chat's model.");
        } else if (session.watch.models?.requestId === pending.id) {
            setPending(undefined);
            if (!pending.undo) setUndo({ ...pending, waitsForTurn: session.watch.models.pending });
            else setUndo(undefined);
        }
    }, [session, pending]);

    useEffect(() => {
        if (pending === undefined) return;
        const timer = setTimeout(() => { setPending(undefined); setError("The host did not confirm the model switch."); }, 15_000);
        return () => clearTimeout(timer);
    }, [pending]);

    useEffect(() => {
        if (undo === undefined) return;
        const timer = setTimeout(() => setUndo(undefined), 6000);
        return () => clearTimeout(timer);
    }, [undo]);

    const switchTo = async (entry: ModelEntry, expectedAgent: string, revert?: PendingSwitch): Promise<void> => {
        const current = sessionForPlacement(router.route, activeSession(), rightPane);
        if (current === undefined || current.agentId !== expectedAgent || current.watch.phase !== "attached" || current.watch.models === undefined || bridge === undefined) {
            setError("Open a chat before switching models."); return;
        }
        setBusy(true);
        try {
            const result = await bridge.listProviders();
            const currentAgain = sessionForPlacement(router.route, activeSession(), rightPane);
            if (!result.ok || currentAgain?.agentId !== current.agentId || currentAgain.watch.phase !== "attached") throw new Error("The chat or provider is no longer available.");
            setProviders(result.providers);
            const models = discoverModels(currentAgain.watch.models?.settings, result.providers);
            if (!models.some((candidate) => candidate.model === entry.model && candidate.provider === entry.provider)) throw new Error("This model is not available on a connected provider.");
            const prior = currentAgain.watch.models?.settings;
            if (prior === undefined) throw new Error("The chat's current model is unavailable.");
            if (revert !== undefined && (prior.model !== revert.target.model || (prior.provider !== undefined && prior.provider !== revert.target.provider))) throw new Error("This chat's model has changed since the switch.");
            const oldProvider = prior.provider ?? models.find((candidate) => candidate.model === prior.model)?.provider;
            if (oldProvider === undefined) throw new Error("The chat's current provider is unavailable.");
            const id = freshRequestId("discover-model");
            const before = { provider: oldProvider, model: prior.model, ...(prior.effort === undefined ? {} : { effort: prior.effort }) };
            setPending({ id, agentId: current.agentId, before: revert?.before ?? before, name: entry.label, undo: revert !== undefined, target: { provider: entry.provider, model: entry.model } });
            currentAgain.send(switchSessionModelCommand(id, entry.provider, entry.model, revert === undefined ? undefined : revert.before.effort ?? null));
            setConfirm(undefined);
            setStripExpanded(false);
            setError(undefined);
        } catch (cause) {
            setPending(undefined);
            setError(cause instanceof Error ? cause.message : "Could not switch this chat's model.");
        } finally { setBusy(false); }
    };
    const connectSelected = (): void => {
        if (unconnected !== undefined) requestProviderWizard(unconnected.provider);
        showTarget("settings.providers", run);
    };
    const old = undo === undefined ? undefined : available.find((entry) => entry.provider === undo.before.provider && entry.model === undo.before.model);
    const slot = (agentId: string): Element | undefined => Array.from(document.querySelectorAll("[data-discover-agent]"))
        .find((element) => element.getAttribute("data-discover-agent") === agentId && element.closest(".session-page:not([hidden])") !== null);
    const confirmSlot = confirm === undefined ? undefined : slot(confirm.agentId);
    const undoSlot = undo === undefined ? undefined : slot(undo.agentId);
    const target = addToChatTarget(router.route, session, newChat, rightPane);
    const add = (entry: ModelEntry): void => {
        if (target.kind === "session") setConfirm({ entry, agentId: target.session.agentId });
        else if (target.kind === "new-chat") target.newChat.pick({ provider: entry.provider, model: entry.model });
        setStripExpanded(false);
    };
    const addButton = (entry: ModelEntry, compact = false) => <button
        type="button"
        className="button button-primary"
        disabled={busy || pending !== undefined || target.kind === "none"}
        title={target.kind === "none" ? "Open a chat to add this model" : undefined}
        aria-label={compact ? "Add to chat" : undefined}
        onClick={() => add(entry)}
    >{compact ? "Add" : "Add to chat"}</button>;
    const barName = match?.label ?? (selected === undefined ? "Discover" : selected);
    const barStatus = (compact: boolean) => selected === undefined ? "Select a model to see availability."
        : match === undefined ? "Not on your providers"
            : addToChatStatus(target, match, providerName, compact);
    const frameSource = `${pageServer.url}${PAGE_PATH}${themeKey === "" ? "" : `#theme=${encodeURIComponent(themeKey)}`}`;
    return <div className="discover-frame">
        <iframe key={`${pageServer.url}:${round}:${themeKey}`} ref={frame} className="browser-frame" title="Discover" sandbox="allow-scripts" hidden={suspended} src={frameSource} onLoad={() => setLoaded(true)} />
        <div className="discover-actions" data-expanded={stripExpanded}>
            {stripExpanded ? <>
                <div className="discover-strip-head">
                    <div className="discover-kicker">Vera · checked on this device</div>
                    <button type="button" className="discover-text-button" aria-expanded="true" onClick={() => setStripExpanded(false)}>Hide</button>
                </div>
                {selected === undefined ? <p className="discover-note">Select a model to see availability.</p> : match === undefined ? (
                    <div className="discover-strip-row">
                        <button type="button" className="button" onClick={connectSelected}>Connect {unconnected === undefined ? selectedFeedProvider ?? "provider" : providerName(unconnected.provider)}</button>
                        <span className="discover-warning">Not on your providers yet</span>
                    </div>
                ) : (
                    <div className="discover-strip-row">
                        {addButton(match)}
                        <span className="discover-available" role={target.kind === "new-chat" ? "status" : undefined}>{addToChatStatus(target, match, providerName, false)}</span>
                        {matches.length > 1 ? <label className="discover-provider-choice">
                            <span>Provider</span>
                            <select aria-label="Provider" value={match.provider} onChange={(event) => setChosenProvider(event.currentTarget.value)}>
                                {matches.map((entry) => <option key={entry.provider} value={entry.provider}>{providerName(entry.provider)}</option>)}
                            </select>
                        </label> : null}
                    </div>
                )}
            </> : (
                <div className="discover-bar-row">
                    <div
                        className="discover-bar"
                        role="button"
                        tabIndex={0}
                        aria-expanded="false"
                        aria-label="Show Discover details"
                        onClick={() => setStripExpanded(true)}
                        onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            setStripExpanded(true);
                        }}
                    >
                        <span className="discover-bar-name">{barName}</span>
                        <span className={match === undefined ? "discover-warning discover-bar-status" : "discover-bar-status"}>{barStatus(true)}</span>
                        <span className="discover-bar-hint">Details</span>
                    </div>
                    {selected !== undefined && match !== undefined ? addButton(match, true) : null}
                </div>
            )}
        </div>
        {error === undefined ? null : <p className="discover-error" role="alert">{error}</p>}
        {confirm === undefined || confirmSlot === undefined ? null : createPortal(<DiscoverConfirmation label={confirm.entry.label} provider={providerName(confirm.entry.provider)} disabled={busy || pending !== undefined}
            onConfirm={() => { void switchTo(confirm.entry, confirm.agentId); }}
            onDismiss={() => { setConfirm(undefined); setStripExpanded(false); }} />, confirmSlot)}
        {undo === undefined || undoSlot === undefined ? null : createPortal(<div className="discover-toast" role="status"><span>This chat now uses {undo.name}</span><button type="button" className="discover-text-button" disabled={old === undefined || busy || pending !== undefined || placedSession?.agentId !== undo.agentId} onClick={() => { if (old !== undefined) void switchTo(old, undo.agentId, undo); }}>Undo</button></div>, undoSlot)}
    </div>;
}

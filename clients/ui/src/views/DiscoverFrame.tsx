import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DISCOVER_CHANNEL, parseDiscoverMessage } from "../../../../extensions/discover/messages.ts";
import { freshRequestId } from "../composer/requests.ts";
import { showTarget } from "../commands/show-target.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { discoverModels, sharedDiscoverModels } from "../models/discover.ts";
import { switchSessionModelCommand } from "../models/commands.ts";
import { parseModelSettings, type ModelChoice, type ModelEntry, type ModelSettings } from "../models/settings.ts";
import type { AnnexPagesAnswer, ProviderStatus } from "../protocol/bridge.ts";
import { activeSession, useActiveSession } from "../session/activeSession.ts";
import { setDiscoverSharing } from "../state/discoverSharing.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import "../styles/discover.css";

interface Props {
    readonly annex: AnnexPagesAnswer;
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

export function DiscoverFrame({ annex, round, visible, suspended = false }: Props) {
    const frame = useRef<HTMLIFrameElement>(null);
    const { run } = useWorkbench();
    const session = useActiveSession();
    const flags = useDesktopFlags();
    const shared = flags.discoverShare === "on";
    const [providers, setProviders] = useState<readonly ProviderStatus[]>([]);
    const [fallback, setFallback] = useState<ModelSettings | undefined>();
    const [availabilityReady, setAvailabilityReady] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [selected, setSelected] = useState<string | undefined>();
    const [confirm, setConfirm] = useState<{ readonly entry: ModelEntry; readonly agentId: string } | undefined>();
    const [consent, setConsent] = useState(false);
    const [listPage, setListPage] = useState<number | undefined>();
    const [busy, setBusy] = useState(false);
    const [stopFailed, setStopFailed] = useState(false);
    const [error, setError] = useState<string | undefined>();
    const [pending, setPending] = useState<PendingSwitch | undefined>();
    const [undo, setUndo] = useState<PendingSwitch | undefined>();
    const settings = session?.watch.models?.settings ?? fallback;
    const available = useMemo(() => discoverModels(settings, providers), [settings, providers]);
    const list = useMemo(() => sharedDiscoverModels(settings, providers), [settings, providers]);
    const match = available.find((entry) => entry.model === selected);
    const unconnected = settings?.catalog.find((entry) => entry.model === selected);
    const providerName = (id: string): string => providers.find((provider) => provider.id === id)?.name ?? id;
    const bridge = window.veraDesktop;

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
    }, [shared, annex.url, round]);

    useEffect(() => {
        if (!loaded || !shared || !availabilityReady || !visible || suspended) return;
        frame.current?.contentWindow?.postMessage({ channel: DISCOVER_CHANNEL, type: "model-list", models: list }, "*");
    }, [loaded, shared, availabilityReady, visible, suspended, list]);

    useEffect(() => {
        const receive = (event: MessageEvent): void => {
            if (!visible || suspended || event.source !== frame.current?.contentWindow || event.origin !== "null") return;
            const message = parseDiscoverMessage(event.data);
            if (message === undefined) return;
            if (message.type === "request-model-list") { setConsent(true); return; }
            setSelected(message.model);
            if (message.type === "add-to-chat") {
                const entry = available.find((candidate) => candidate.model === message.model);
                const current = activeSession();
                if (entry !== undefined && current !== undefined) setConfirm({ entry, agentId: current.agentId });
            }
        };
        window.addEventListener("message", receive);
        return () => window.removeEventListener("message", receive);
    }, [visible, suspended, available]);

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

    const switchTo = async (entry: ModelEntry, expectedAgent: string, revert?: PendingSwitch): Promise<void> => {
        const current = activeSession();
        if (current === undefined || current.agentId !== expectedAgent || current.watch.phase !== "attached" || current.watch.models === undefined || bridge === undefined) {
            setError("Open a chat before switching models."); return;
        }
        setBusy(true);
        try {
            const result = await bridge.listProviders();
            const currentAgain = activeSession();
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
            setError(undefined);
        } catch (cause) {
            setPending(undefined);
            setError(cause instanceof Error ? cause.message : "Could not switch this chat's model.");
        } finally { setBusy(false); }
    };
    const stopSharing = (): void => { setBusy(true); void setDiscoverSharing(false).then((saved) => { setStopFailed(!saved); setError(saved ? undefined : "Could not save this change. Sharing may resume after restart."); }).finally(() => setBusy(false)); };
    const old = undo === undefined ? undefined : available.find((entry) => entry.provider === undo.before.provider && entry.model === undo.before.model);
    const slot = (agentId: string): Element | undefined => Array.from(document.querySelectorAll("[data-discover-agent]"))
        .find((element) => element.getAttribute("data-discover-agent") === agentId && element.closest(".session-page:not([hidden])") !== null);
    const confirmSlot = confirm === undefined ? undefined : slot(confirm.agentId);
    const undoSlot = undo === undefined ? undefined : slot(undo.agentId);
    return <div className="discover-frame">
        <iframe key={`${annex.url}:${round}:${shared}`} ref={frame} className="browser-frame" title="Discover" sandbox="allow-scripts" hidden={suspended} src={`${annex.url}x/vera.discover/discover/api/view`} onLoad={() => setLoaded(true)} />
        <div className="discover-actions">
            {selected === undefined ? <span>Select a model to see availability.</span> : match === undefined
                ? <><button type="button" className="button" onClick={() => showTarget("settings.providers", run)}>Connect {unconnected === undefined ? "provider" : providerName(unconnected.provider)}</button><span>Not on your providers yet</span></>
                : <><button type="button" className="button" disabled={session === undefined || busy || pending !== undefined} onClick={() => { if (session !== undefined) setConfirm({ entry: match, agentId: session.agentId }); }}>Add to chat</button><span>You have this via {providerName(match.provider)}</span></>}
            {shared ? <button type="button" className="button" disabled={busy} onClick={stopSharing}>Stop sharing</button> : <button type="button" className="button" onClick={() => setConsent(true)}>Personalize…</button>}
        </div>
        {error === undefined ? null : <p role="alert">{error} {stopFailed ? <button type="button" disabled={busy} onClick={stopSharing}>Retry saving</button> : null}</p>}
        {confirm === undefined || confirmSlot === undefined ? null : createPortal(<div className="discover-confirm" role="dialog" aria-label="Confirm model switch">
            <p>Use {confirm.entry.label} in this chat? Runs through {providerName(confirm.entry.provider)}. Only the model name was shared with Vera. Your defaults and other chats stay as they are.</p>
            <button type="button" className="button button-primary" disabled={busy || pending !== undefined} onClick={() => { void switchTo(confirm.entry, confirm.agentId); }}>Use in this chat</button>
            <button type="button" className="button" onClick={() => setConfirm(undefined)}>Not now</button>
        </div>, confirmSlot)}
        {undo === undefined || undoSlot === undefined ? null : createPortal(<div className="discover-toast" role="status">{undo.waitsForTurn ? `Will use ${undo.name} after the current turn.` : `Using ${undo.name} in this chat.`} <button type="button" disabled={old === undefined || busy || pending !== undefined || session?.agentId !== undo.agentId} onClick={() => { if (old !== undefined) void switchTo(old, undo.agentId, undo); }}>Undo</button></div>, undoSlot)}
        {consent ? <div className="discover-card" role="dialog" aria-modal="true" aria-label="Share your model list with Discover?">
            <h2>Share your model list with Discover?</h2>
            <p>Shared: model names and which provider each is on.</p>
            <p>Never shared: keys, plans, chats, files, usage, spend.</p>
            {availabilityReady ? <button type="button" onClick={() => setListPage(listPage === undefined ? 0 : undefined)}>See the exact list ({list.length} models)</button> : <p>{error ?? "Loading model availability…"}</p>}
            {listPage === undefined ? null : <><ul>{list.slice(listPage * 50, (listPage + 1) * 50).map((item) => <li key={`${item.provider}/${item.model}`}>{item.model} · {providerName(item.provider)}</li>)}</ul><button type="button" disabled={listPage === 0} onClick={() => setListPage(listPage - 1)}>Previous</button><button type="button" disabled={(listPage + 1) * 50 >= list.length} onClick={() => setListPage(listPage + 1)}>Next</button></>}
            <div><button type="button" className="button" onClick={() => setConsent(false)}>Keep it generic</button> <button type="button" className="button button-primary" disabled={busy || !availabilityReady} onClick={() => { setBusy(true); void setDiscoverSharing(true).then((saved) => { if (saved) setConsent(false); else setError("Could not save sharing consent."); }).finally(() => setBusy(false)); }}>Share model list</button></div>
        </div> : null}
    </div>;
}

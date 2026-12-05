/** The wizard's side of the runtime: opening it, moving it a step, and the one real request that closes it. */

import type { AgentUpdate } from "../../../src/engine/protocol.ts";
import { credentialRefusal, holdsCredential, providerMessage } from "../../../src/providers/onboarding.ts";
import { findConfiguredProvider } from "../../../src/providers/registry.ts";
import { isRefreshableProvider } from "../../../src/model/refreshable-providers.ts";
import { startingVeraConfig } from "../../../src/config.ts";
import { loadEffectiveVeraConfig, loadOptionalSetupAwareVeraConfig as loadOptionalVeraConfig } from "../../../src/config/effective.ts";
import {
    adoptedModelSettingsPatch,
    shouldAdoptWizardModel,
} from "../onboarding-model-default.ts";
import {
    readProviderCatalogSnapshot,
    writeProviderCatalogSnapshot,
    type ProviderCatalogCacheOptions,
} from "../../../src/model/catalog-cache.ts";
import { readModelCatalog } from "../../../src/providers/read-model-catalog.ts";
import { isHomeClient } from "../home-client.ts";
import type { OnboardingScreenAction } from "../onboarding-screen.ts";
import {
    newWizardSession,
    OUTRIDER_REPO,
    RUNTIME_INSTALL_ROW,
    RUNTIME_MANUAL_ROW,
    RUNTIME_REGISTER_ROW,
    wizardOpensAt,
    wizardScreen,
    type WizardRuntime,
    type WizardSession,
} from "../onboarding-wizard.ts";
import {
    outriderRegisterCommand,
    readInstallPath,
    type OutriderProgress,
} from "../../../src/providers/outrider.ts";
import {
    defaultOutriderDriver,
    installOutrider,
    mergeProgress,
    outriderPresence,
    outriderProfiles,
    registerOutrider,
    rememberOutriderBinary,
    serveOutrider,
    type OutriderDriver,
    type RuntimeCommand,
} from "./outrider-ops.ts";
import { appendTuiError, appendTuiNotice } from "../state.ts";
import { focusedAgentClient, focusedAgentState } from "./agents-dials.ts";
import { requestAgentSettings } from "./diagnostics-ops.ts";
import { focusActiveSurface } from "./focus-switch.ts";
import { modelLevelFacts, onboardingInput } from "./model-pickers.ts";
import { renderState } from "./render-state.ts";
import type { TuiRuntime } from "./runtime.ts";
import { requestPoolAdmission } from "../main.ts";
import { sendCommand } from "./extension-bridge.ts";
import { randomUUID } from "node:crypto";
import {
    beginCreateSession,
    requestModelSettingsChange,
    returnToHome,
} from "./session-ops.ts";

const SPINNER_INTERVAL_MS = 120;

/** The user picked a name off a list, so that name is what they are told about. */
function providerLabel(id: string): string {
    return findConfiguredProvider(id, loadOptionalVeraConfig())?.label ?? id;
}

/** Paints whatever the session now says. Every mutation below ends here. */
export function renderOnboardingWizard(rt: TuiRuntime): void {
    const session = rt.onboardingWizard;
    if (session === undefined) return;
    rt.onboardingWizardView.update(wizardScreen(onboardingInput(rt), session));
    rt.renderer.requestRender();
}

export function updateWizardSession(
    rt: TuiRuntime,
    session: WizardSession,
): void {
    rt.onboardingWizard = session;
    renderOnboardingWizard(rt);
}

/** The wizard takes the terminal, so whatever else was open gives it up. */
function showWizard(rt: TuiRuntime, session: WizardSession): void {
    rt.onboardingWizard = session;
    rt.settingsPicker = undefined;
    rt.secretPrompt = undefined;
    rt.providerForm = undefined;
    rt.composer.blur();
    renderState(rt);
    renderOnboardingWizard(rt);
    focusActiveSurface(rt);
}

export function wizardAdopts(rt: TuiRuntime, provider: string | undefined): boolean {
    const config = loadOptionalVeraConfig() ?? startingVeraConfig();
    return shouldAdoptWizardModel(config, focusedAgentState(rt), provider);
}

export function openOnboardingWizard(rt: TuiRuntime): void {
    const input = onboardingInput(rt);
    const at = wizardOpensAt(input);
    const chosen = at === "provider" ? undefined : input.config?.provider;
    showWizard(rt, {
        ...newWizardSession(at),
        ...(wizardAdopts(rt, chosen) ? { adopts: true } : {}),
        ...(chosen === undefined ? {} : { chosen }),
    });
    if (at === "model" && chosen !== undefined) {
        requestWizardModels(rt, chosen);
    }
}

/** A provider that cleared its own gate somewhere else still owes the user a model, and there is one place that asks for one. */
export function enterWizardModelStep(
    rt: TuiRuntime,
    provider: string,
    confirmation?: string,
): void {
    showWizard(rt, {
        ...newWizardSession("model"),
        ...(wizardAdopts(rt, provider) ? { adopts: true } : {}),
        chosen: provider,
        ...(confirmation === undefined ? {} : { confirmation }),
    });
    requestWizardModels(rt, provider);
}

/** A provider Vera can put on the machine owes the user a binary before it owes them a model, and there is one place that asks for one. */
export function enterWizardInstallStep(
    rt: TuiRuntime,
    provider: string,
): void {
    showWizard(rt, {
        ...newWizardSession("key"),
        ...(wizardAdopts(rt, provider) ? { adopts: true } : {}),
        chosen: provider,
        runtime: { state: "checking", progress: [] },
    });
    startWizardSpinner(rt);
    void checkRuntime(rt, provider);
}

export function closeOnboardingWizard(rt: TuiRuntime): void {
    rt.onboardingVerification?.controller?.abort();
    rt.onboardingVerification = undefined;
    stopWizardSpinner(rt);
    clearRuntimeCommand(rt);
    rt.onboardingWizard = undefined;
    rt.pendingOnboardingStep = undefined;
    renderState(rt);
    focusActiveSurface(rt);
}

function stopWizardSpinner(rt: TuiRuntime): void {
    if (rt.onboardingWizardTimer === undefined) return;
    clearInterval(rt.onboardingWizardTimer);
    rt.onboardingWizardTimer = undefined;
}

const RUNTIME_WORKING = ["checking", "installing", "starting"];

/** The spinner and the elapsed count are the only thing moving while a command or a request is out, so they get their own tick. */
function startWizardSpinner(rt: TuiRuntime): void {
    stopWizardSpinner(rt);
    const startedAt = Date.now();
    rt.onboardingWizardTimer = setInterval(() => {
        const session = rt.onboardingWizard;
        const elapsedSeconds = Math.floor((Date.now() - startedAt) / 1000);
        if (session?.verifying !== undefined) {
            updateWizardSession(rt, {
                ...session,
                spinnerFrame: session.spinnerFrame + 1,
                verifying: { ...session.verifying, elapsedSeconds },
            });
            return;
        }
        if (
            session?.runtime !== undefined
            && RUNTIME_WORKING.includes(session.runtime.state)
        ) {
            updateWizardSession(rt, {
                ...session,
                spinnerFrame: session.spinnerFrame + 1,
                runtime: { ...session.runtime, elapsedSeconds },
            });
            return;
        }
        stopWizardSpinner(rt);
    }, SPINNER_INTERVAL_MS);
}

/** A model list belongs to a conversation, so the wizard opens one and holds the step until its settings arrive. */
function requestWizardModels(rt: TuiRuntime, provider: string): void {
    const session = rt.onboardingWizard;
    // The list is out, so the step says so rather than showing an empty one.
    const refreshable = isRefreshableProvider(
        provider,
        loadOptionalVeraConfig() ?? {},
    );
    if (session !== undefined && refreshable) {
        const { alert: _dropped, ...rest } = session;
        updateWizardSession(rt, { ...rest, asking: true });
    }
    if (!isHomeClient(rt.client)) {
        if (refreshable) {
            fillWizardModels(rt, provider);
            askProviderForModels(rt, provider);
        } else {
            const requestId = randomUUID();
            rt.pendingOnboardingStep = { provider, requestId };
            requestAgentSettings(rt, focusedAgentClient(rt), requestId);
        }
        return;
    }
    rt.pendingOnboardingStep = { provider };
    beginCreateSession(rt, "stop");
}

/** Refreshable providers supply a fresh list for each visit. */
function askProviderForModels(rt: TuiRuntime, provider: string): void {
    const session = rt.onboardingWizard;
    if (
        session === undefined
        || !isRefreshableProvider(provider, loadOptionalVeraConfig() ?? {})
    ) return;
    const requestId = randomUUID();
    rt.onboardingCatalogRefresh = requestId;
    const { alert: _dropped, ...rest } = session;
    updateWizardSession(rt, { ...rest, asking: true });
    sendCommand(rt, { type: "catalog_refresh", requestId, provider });
}

/** The provider has answered, so the list stands on its own words. */
export function wizardTookCatalogRefresh(
    rt: TuiRuntime,
    requestId: string,
): boolean {
    if (rt.onboardingCatalogRefresh !== requestId) return false;
    rt.onboardingCatalogRefresh = undefined;
    const session = rt.onboardingWizard;
    if (session === undefined || session.at !== "model") return true;
    const { asking: _answered, ...rest } = session;
    rt.onboardingWizard = rest;
    fillWizardModels(rt, session.chosen ?? "");
    return true;
}

/** The runtime names its own profiles, so the list is asked for rather than held in Vera. What Vera keeps is the words for the ids it has words for, which is why the answer comes back through the same fill. */
async function askRuntimeForProfiles(
    rt: TuiRuntime,
    provider: string,
): Promise<void> {
    const roster = await outriderProfiles(outriderDriver(rt));
    const session = rt.onboardingWizard;
    if (session === undefined || session.chosen !== provider) return;
    fillWizardModels(rt, provider, roster);
}

function fillWizardModels(
    rt: TuiRuntime,
    provider: string,
    roster?: readonly string[],
): void {
    const session = rt.onboardingWizard;
    if (session === undefined) return;
    const live = (focusedAgentState(rt).modelSettings?.availableModels ?? [])
        .filter((model) => model.provider === provider)
        .map((model) => ({
            id: model.model,
            label: model.label,
            ...(model.onPareto === true ? { onPareto: true } : {}),
            ...(model.pricing === undefined
                ? {}
                : { outputPrice: model.pricing.output }),
            ...(model.waScore === undefined ? {} : { waScore: model.waScore }),
        }));
    // A local gateway lists nothing until it is up, and it does not come up
    // until a profile is picked. Until then the profiles are the runtime's own
    // answer, which is a command away rather than to hand.
    const descriptor = findConfiguredProvider(provider, loadOptionalVeraConfig());
    const local = live.length === 0 && descriptor?.localRuntime !== undefined;
    if (local && roster === undefined) {
        void askRuntimeForProfiles(rt, provider);
        return;
    }
    const models = local
        ? (roster ?? []).map((id) => ({ id, label: id }))
        : live;
    if (models.length === 0) {
        updateWizardSession(rt, {
            ...session,
            at: "model",
            // A bundled list is available without a provider refresh response.
            ...(session.asking === true || !isRefreshableProvider(
                provider,
                loadOptionalVeraConfig() ?? {},
            )
                ? {}
                : { alert: `${providerLabel(provider)} listed no models` }),
        });
        return;
    }
    const { alert: _dropped, ...rest } = session;
    updateWizardSession(rt, { ...rest, at: "model", models });
}

/** Called when a conversation reports its models. True when the wizard took them. */
export function wizardTookModelSettings(rt: TuiRuntime, requestId: string): boolean {
    const pending = rt.pendingOnboardingStep;
    if (
        pending === undefined
        || rt.onboardingWizard === undefined
        || (pending.requestId !== undefined && pending.requestId !== requestId)
    ) {
        return false;
    }
    rt.pendingOnboardingStep = undefined;
    const { provider } = pending;
    fillWizardModels(rt, provider);
    if (isRefreshableProvider(provider, loadOptionalVeraConfig() ?? {})) {
        askProviderForModels(rt, provider);
    }
    return true;
}

function chooseProvider(
    rt: TuiRuntime,
    session: WizardSession,
    id: string,
): void {
    const provider = onboardingInput(rt).providers.find((entry) => entry.id === id);
    if (provider === undefined) return;
    // Whatever the last provider's runtime was doing is no longer this
    // wizard's business, so the answer is dropped with the step.
    const { alert: _dropped, runtime: _stale, ...rest } = session;
    if (provider.localRuntime !== undefined) {
        updateWizardSession(rt, {
            ...rest,
            chosen: id,
            at: "key",
            selected: undefined,
            runtime: { state: "checking", progress: [] },
        });
        startWizardSpinner(rt);
        void checkRuntime(rt, id);
        return;
    }
    // A key already in the shell or the keychain is an answered gate. Asking
    // for it again leaves nothing to press, since an empty field submits
    // nothing.
    if (
        (provider.credential === "api_key"
            || provider.credential === "api_key_optional")
        && !holdsCredential(provider, onboardingInput(rt))
    ) {
        updateWizardSession(rt, {
            ...rest,
            chosen: id,
            at: "key",
            key: "",
            selected: undefined,
        });
        return;
    }
    updateWizardSession(rt, {
        ...rest,
        chosen: id,
        at: "model",
        selected: undefined,
    });
    requestWizardModels(rt, id);
}

/** Progress arrives a line at a time and only the newest line per file is worth drawing, so the merge happens here rather than in the view. */
function recordRuntimeProgress(rt: TuiRuntime, line: OutriderProgress): void {
    const session = rt.onboardingWizard;
    const runtime = session?.runtime;
    if (session === undefined || runtime === undefined) return;
    updateWizardSession(rt, {
        ...session,
        runtime: {
            ...runtime,
            progress: mergeProgress(runtime.progress, line),
        },
    });
}

function clearRuntimeCommand(rt: TuiRuntime): void {
    rt.onboardingRuntimeCommand?.stop();
    rt.onboardingRuntimeCommand = undefined;
}

/** Present means the binary is here, not that a gateway is up: bringing one up needs a profile, which is the next step's question. */
function runtimeIsPresent(
    rt: TuiRuntime,
    session: WizardSession,
    provider: string,
): void {
    const { alert: _dropped, ...rest } = session;
    updateWizardSession(rt, {
        ...rest,
        at: "model",
        selected: undefined,
        runtime: { state: "present", progress: [] },
    });
    requestWizardModels(rt, provider);
}

/** `said` is what an install that has just finished reported. An install can succeed and still leave nothing Vera can run, and the installer explains that on its own stream, so the screen repeats it rather than saying only that the binary is absent. */
async function checkRuntime(
    rt: TuiRuntime,
    provider: string,
    said = "",
): Promise<void> {
    const presence = await outriderPresence(outriderDriver(rt));
    const session = rt.onboardingWizard;
    if (session === undefined || session.chosen !== provider) return;
    if (session.runtime?.state !== "checking") return;
    stopWizardSpinner(rt);
    if (presence.state === "absent") {
        updateWizardSession(rt, {
            ...session,
            runtime: {
                state: "absent",
                progress: [],
                ...(presence.unregistered === undefined
                    ? {}
                    : { unregistered: presence.unregistered }),
            },
            ...(said === "" ? {} : { alert: said }),
        });
        return;
    }
    runtimeIsPresent(rt, session, provider);
}

/** Registers a command the app already carries. Nothing is fetched, so the only thing that can go wrong is the link itself. */
function registerRuntime(
    rt: TuiRuntime,
    session: WizardSession,
    provider: string,
    binary: string,
): void {
    const { alert: _dropped, ...rest } = session;
    updateWizardSession(rt, {
        ...rest,
        runtime: { state: "installing", progress: [], unregistered: binary },
    });
    startWizardSpinner(rt);
    rt.onboardingRuntimeCommand = registerOutrider(binary, (line) => {
        recordRuntimeProgress(rt, line);
    }, outriderDriver(rt));
    const command = rt.onboardingRuntimeCommand;
    void command.finished.then(async (result) => {
        if (rt.onboardingRuntimeCommand !== command) return;
        rt.onboardingRuntimeCommand = undefined;
        const live = rt.onboardingWizard;
        if (live === undefined || live.runtime?.state !== "installing") return;
        if (!result.ok) {
            stopWizardSpinner(rt);
            updateWizardSession(rt, {
                ...live,
                runtime: { state: "absent", progress: [], unregistered: binary },
                alert: `could not register Outrider${
                    result.detail === "" ? "" : `: ${result.detail}`
                }`,
            });
            return;
        }
        updateWizardSession(rt, {
            ...live,
            runtime: { state: "checking", progress: [] },
        });
        await checkRuntime(rt, provider, result.detail);
    });
}

function installRuntime(
    rt: TuiRuntime,
    session: WizardSession,
    provider: string,
): void {
    const { alert: _dropped, ...rest } = session;
    updateWizardSession(rt, {
        ...rest,
        runtime: { state: "installing", progress: [] },
    });
    startWizardSpinner(rt);
    rt.onboardingRuntimeCommand = installOutrider((line) => {
        recordRuntimeProgress(rt, line);
    }, outriderDriver(rt));
    const command = rt.onboardingRuntimeCommand;
    void command.finished.then(async (result) => {
        if (rt.onboardingRuntimeCommand !== command) return;
        rt.onboardingRuntimeCommand = undefined;
        const live = rt.onboardingWizard;
        if (live === undefined || live.runtime?.state !== "installing") return;
        if (!result.ok) {
            stopWizardSpinner(rt);
            updateWizardSession(rt, {
                ...live,
                runtime: { state: "absent", progress: [] },
                alert: `could not install Outrider${
                    result.detail === "" ? "" : `: ${result.detail}`
                }`,
            });
            return;
        }
        // The installer names the path it placed the binary at, which is what
        // gets run from here. A directory that was not on PATH when the wizard
        // started is not on it now either.
        const placed = readInstallPath(result.stdout);
        if (placed !== undefined) rememberOutriderBinary(placed);
        updateWizardSession(rt, {
            ...live,
            runtime: { state: "checking", progress: [] },
        });
        await checkRuntime(rt, provider, result.detail);
    });
}

function outriderDriver(rt: TuiRuntime): OutriderDriver {
    return rt.dependencies.outrider ?? defaultOutriderDriver;
}

/** A local profile is not reachable until it is fetched and up, so the model step starts it before the same gate every other provider passes. */
function startRuntimeProfile(
    rt: TuiRuntime,
    session: WizardSession,
    provider: string,
    profile: string,
): void {
    const { alert: _dropped, ...rest } = session;
    updateWizardSession(rt, {
        ...rest,
        selected: profile,
        runtime: { state: "starting", progress: [] },
    });
    startWizardSpinner(rt);
    rt.onboardingRuntimeCommand = serveOutrider(profile, (line) => {
        recordRuntimeProgress(rt, line);
    }, outriderDriver(rt));
    const command = rt.onboardingRuntimeCommand;
    void command.finished.then((result) => {
        if (rt.onboardingRuntimeCommand !== command) return;
        rt.onboardingRuntimeCommand = undefined;
        const live = rt.onboardingWizard;
        if (live === undefined || live.runtime?.state !== "starting") return;
        stopWizardSpinner(rt);
        const settled: WizardSession = {
            ...live,
            runtime: { state: "present", progress: [] },
        };
        if (!result.ok) {
            updateWizardSession(rt, {
                ...settled,
                alert: `${profile} did not start${
                    result.detail === "" ? "" : `: ${result.detail}`
                }`,
            });
            return;
        }
        beginWizardVerification(rt, settled, provider, profile);
    });
}

/** The user says they will put the binary there themselves, so the wizard gets out of the way and leaves the address behind. */
function leaveRuntimeToTheUser(rt: TuiRuntime, unregistered?: string): void {
    closeOnboardingWizard(rt);
    rt.state = appendTuiNotice(
        rt.state,
        unregistered === undefined
            ? `install Outrider from ${OUTRIDER_REPO}, then pick Connect a provider again`
            : `run ${outriderRegisterCommand(unregistered).join(" ")}, then pick Connect a provider again`,
    );
    renderState(rt);
    if (!isHomeClient(rt.client)) returnToHome(rt);
}

function beginWizardVerification(
    rt: TuiRuntime,
    session: WizardSession,
    provider: string,
    model: string,
): void {
    const setupRequired = loadEffectiveVeraConfig()?.setupRequired === true;
    const requestId = setupRequired ? randomUUID() : requestPoolAdmission(rt, provider, model, true);
    const controller = setupRequired ? new AbortController() : undefined;
    rt.onboardingVerification = { requestId, provider, model, ...(controller === undefined ? {} : { controller }) };
    updateWizardSession(rt, {
        ...session,
        verifying: {
            model,
            elapsedSeconds: 0,
            reachable: false,
            answered: false,
        },
    });
    startWizardSpinner(rt);
    if (setupRequired) {
        const select = rt.dependencies.selectProviderModel;
        void (select === undefined
            ? Promise.reject(new Error("This host does not support provider setup."))
            : select(provider, model, controller?.signal)).then(() => {
            const adopts = rt.onboardingWizard?.adopts === true;
            if (!settleWizardVerification(rt, { type: "pool_admission_result", requestId, provider, model, verdict: "added" })) return;
            if (!adopts && rt.onboardingPromptWaiting) {
                const settingsRequest = randomUUID();
                rt.onboardingPromptRequest = settingsRequest;
                requestAgentSettings(rt, focusedAgentClient(rt), settingsRequest);
            }
        }).catch((error: unknown) => {
            settleWizardVerification(rt, {
                type: "pool_admission_result", requestId, provider, model, verdict: "unavailable",
                reason: error instanceof Error ? error.message : String(error),
            });
        });
    }
}

/** One step back, and the answer that step held is dropped so it is asked again. */
function stepBack(rt: TuiRuntime, session: WizardSession): void {
    const { alert: _dropped, runtime: _stale, ...rest } = session;
    if (session.at === "model") {
        const provider = findConfiguredProvider(
            session.chosen ?? "",
            loadOptionalVeraConfig(),
        );
        if (provider !== undefined && provider.credential !== "none") {
            updateWizardSession(rt, { ...rest, at: "key", selected: undefined });
            return;
        }
        updateWizardSession(rt, {
            ...rest,
            at: "provider",
            chosen: undefined,
            selected: undefined,
        });
        return;
    }
    updateWizardSession(rt, {
        ...rest,
        at: "provider",
        chosen: undefined,
        key: "",
        selected: undefined,
    });
}

export function runOnboardingWizardAction(
    rt: TuiRuntime,
    action: OnboardingScreenAction,
): void {
    const session = rt.onboardingWizard;
    if (session === undefined) return;
    if (action.kind === "leave") {
        closeOnboardingWizard(rt);
        if (!isHomeClient(rt.client)) returnToHome(rt);
        return;
    }
    const runtime = session.runtime;
    if (runtime !== undefined && runtime.state !== "checking") {
        // A command in flight owns the screen, and the only key it offers is
        // the one that stops it.
        if (runtime.state === "installing" || runtime.state === "starting") {
            clearRuntimeCommand(rt);
            stopWizardSpinner(rt);
            updateWizardSession(rt, {
                ...session,
                runtime: {
                    state: runtime.state === "installing" ? "absent" : "present",
                    progress: [],
                },
            });
            return;
        }
        if (runtime.state === "absent" && action.kind === "choose") {
            if (action.id === RUNTIME_INSTALL_ROW) {
                installRuntime(rt, session, session.chosen ?? "");
            } else if (action.id === RUNTIME_REGISTER_ROW && runtime.unregistered !== undefined) {
                registerRuntime(rt, session, session.chosen ?? "", runtime.unregistered);
            } else if (action.id === RUNTIME_MANUAL_ROW) {
                leaveRuntimeToTheUser(rt, runtime.unregistered);
            }
            return;
        }
    }
    if (session.verifying !== undefined) {
        // The only key the verify screen offers is the one that abandons it.
        stopWizardSpinner(rt);
        rt.onboardingVerification?.controller?.abort();
        rt.onboardingVerification = undefined;
        const { verifying: _dropped, alert: _stale, ...rest } = session;
        updateWizardSession(rt, rest);
        return;
    }
    if (session.connected !== undefined) {
        closeOnboardingWizard(rt);
        return;
    }
    if (action.kind === "back") {
        stepBack(rt, session);
        return;
    }
    if (action.kind === "submit") {
        const provider = session.chosen;
        if (provider === undefined || action.value === "") return;
        if (rt.connectingProviders.has(provider)) return;
        const save = rt.dependencies.saveProviderKey;
        rt.connectingProviders.add(provider);
        void (save === undefined ? Promise.reject(new Error("This host does not support provider sign-in.")) : save(provider, action.value)).then(() => {
            rt.connectingProviders.delete(provider);
            const live = rt.onboardingWizard;
            if (live === undefined || live.chosen !== provider || live.at !== "key") return;
            rt.state = appendTuiNotice(rt.state, `${providerLabel(provider)} key works`);
            requestAgentSettings(rt, focusedAgentClient(rt));
            const { alert: _dropped, ...rest } = live;
            updateWizardSession(rt, {
                ...rest,
                at: "model",
                confirmation: `${providerLabel(provider)} key works`,
            });
            requestWizardModels(rt, provider);
        }, (error: unknown) => {
            rt.connectingProviders.delete(provider);
            const live = rt.onboardingWizard;
            if (live === undefined || live.chosen !== provider || live.at !== "key") return;
            updateWizardSession(rt, { ...live, alert: error instanceof Error ? error.message : String(error) });
        });
        return;
    }
    if (action.kind !== "choose") return;
    if (session.at === "provider") {
        chooseProvider(rt, session, action.id);
        return;
    }
    if (session.at === "model" && session.chosen !== undefined) {
        if (runtime !== undefined) {
            startRuntimeProfile(rt, session, session.chosen, action.id);
            return;
        }
        beginWizardVerification(rt, session, session.chosen, action.id);
    }
}

/** The gate closes on an answer, not on a stored key. A refusal is about the credential, so it sends the user one step back with the provider's own words. */
/** A local endpoint counts as connected only once a catalog snapshot exists, and nothing refreshes one for a runtime Vera drives itself. Verification is the moment the gateway is known to be up, so the listing is read here. A listing that cannot be read still leaves the model that just answered, because that much was proved. */
export async function recordLocalCatalog(
    provider: string,
    model: string,
    options: ProviderCatalogCacheOptions & { readonly fetch?: typeof fetch } = {},
): Promise<void> {
    const descriptor = findConfiguredProvider(provider, loadOptionalVeraConfig());
    if (descriptor?.localRuntime === undefined || descriptor.baseUrl === undefined
        || descriptor.protocol === undefined) return;
    if (readProviderCatalogSnapshot(provider, options).fetched_at !== undefined) return;
    const catalog = await readModelCatalog({
        provider,
        baseUrl: descriptor.baseUrl,
        protocol: descriptor.protocol,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    }).catch(() => undefined);
    writeProviderCatalogSnapshot(catalog ?? {
        schema_version: 2,
        provider,
        fetched_at: new Date().toISOString(),
        models: [{ id: model, label: model, levels: [] }],
    }, options);
}

export function settleWizardVerification(
    rt: TuiRuntime,
    update: Omit<Extract<AgentUpdate, { type: "pool_admission_result" }>, "seq">,
): boolean {
    const session = rt.onboardingWizard;
    const pending = rt.onboardingVerification;
    if (
        session === undefined || pending === undefined
        || pending.requestId !== update.requestId
    ) {
        return false;
    }
    rt.onboardingVerification = undefined;
    stopWizardSpinner(rt);
    const { verifying: _dropped, ...rest } = session;
    const refusal = credentialRefusal(update);
    if (refusal !== undefined) {
        updateWizardSession(rt, {
            ...rest,
            at: "key",
            key: "",
            alert: `${providerLabel(pending.provider)} refused that key: ${
                refusal
            }`,
        });
        return true;
    }
    if (update.verdict !== "added") {
        updateWizardSession(rt, {
            ...rest,
            alert: `${pending.model} did not answer${
                update.reason === undefined
                    ? ""
                    : `: ${providerMessage(update.reason)}`
            }`,
        });
        return true;
    }
    // On a home with nothing connected the answer is also the first model
    // there is, so it becomes the default. Connecting a second provider
    // later leaves the default where the user put it.
    if (session.adopts === true) {
        const facts = modelLevelFacts(rt, pending.provider, pending.model);
        const current = focusedAgentState(rt).modelSettings;
        const currentEffort = current?.provider === pending.provider
            && current.model === pending.model
            && facts?.levels.some((level) => level.id === current.reasoningEffort) === true
            ? current.reasoningEffort
            : undefined;
        const defaultEffort = pending.provider === "deepseek"
            ? currentEffort ?? facts?.defaultLevel
            : undefined;
        const modelRequest = requestModelSettingsChange(
            rt,
            adoptedModelSettingsPatch(
                pending.provider,
                pending.model,
                defaultEffort,
            ),
            `model → ${pending.provider}/${pending.model}`,
            `the model to ${pending.provider}/${pending.model}`,
        );
        if (rt.onboardingPromptWaiting) {
            rt.onboardingPromptRequest = modelRequest;
        }
    }
    void recordLocalCatalog(pending.provider, pending.model);
    updateWizardSession(rt, { ...rest, connected: pending.model });
    return true;
}

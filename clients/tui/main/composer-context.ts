import type { TuiAgentClient } from "../agent-client.ts";
import type { TuiComposer } from "../composer.ts";
import { TuiRightPaneComposers } from "../right-pane-composers.ts";
import type { TuiRightPaneChat } from "../right-pane-state.ts";
import type { TuiRuntime } from "./runtime.ts";

export interface TuiComposerContext {
    readonly composer: TuiComposer;
    pendingImages: TuiRuntime["pendingImages"];
    submitAfterImageAttachment: boolean;
    readonly signal: AbortSignal;
    readonly revision: number;
    isCurrent(): boolean;
}

interface ComposerState {
    pendingImages: TuiRuntime["pendingImages"];
    submitAfterImageAttachment: boolean;
    context?: TuiComposerContext;
    revision: number;
}

interface ContextRegistry {
    main: TuiComposerContext;
    mainController: AbortController;
    readonly sides: TuiRightPaneComposers<ComposerState>;
    readonly chats: Set<TuiRightPaneChat>;
    readonly release: (requestId: string) => void;
    disposed: boolean;
    override?: TuiComposerContext;
}

export interface TuiComposerContextOptions {
    readonly onSubmit: (context: TuiComposerContext) => void;
    readonly onImagePathPaste: (context: TuiComposerContext, path: string) => void;
    readonly onCreate: (context: TuiComposerContext) => void;
    readonly release: (requestId: string) => void;
}

const registries = new WeakMap<TuiRuntime, ContextRegistry>();
const legacy = new WeakMap<TuiRuntime, TuiComposerContext>();

function legacyContext(rt: TuiRuntime): TuiComposerContext {
    let context = legacy.get(rt);
    if (context !== undefined) return context;
    const controller = new AbortController();
    context = {
        get composer() { return rt.composer; },
        get pendingImages() { return rt.pendingImages; },
        set pendingImages(value) { rt.pendingImages = value; },
        get submitAfterImageAttachment() { return rt.submitAfterImageAttachment; },
        set submitAfterImageAttachment(value) { rt.submitAfterImageAttachment = value; },
        signal: controller.signal,
        revision: 0,
        isCurrent: () => !controller.signal.aborted,
    };
    legacy.set(rt, context);
    return context;
}

function mainContext(registry: ContextRegistry, composer: TuiComposer, state: ComposerState): TuiComposerContext {
    const controller = registry.mainController;
    const context: TuiComposerContext = {
        composer,
        get pendingImages() { return state.pendingImages; },
        set pendingImages(value) { state.pendingImages = value; },
        get submitAfterImageAttachment() { return state.submitAfterImageAttachment; },
        set submitAfterImageAttachment(value) { state.submitAfterImageAttachment = value; },
        signal: controller.signal,
        get revision() { return state.revision + composer.editRevision; },
        isCurrent: () => !controller.signal.aborted && !registry.disposed && registry.main === context,
    };
    return context;
}

export function initializeComposerContexts(rt: TuiRuntime, options: TuiComposerContextOptions): void {
    if (registries.has(rt)) return;
    const composer = rt.composer;
    const state: ComposerState = { pendingImages: rt.pendingImages, submitAfterImageAttachment: rt.submitAfterImageAttachment, revision: 0 };
    const registry: ContextRegistry = {
        main: undefined as unknown as TuiComposerContext,
        mainController: new AbortController(),
        chats: new Set(),
        release: options.release,
        disposed: false,
        sides: new TuiRightPaneComposers<ComposerState>(rt.renderer, () => ({ pendingImages: [], submitAfterImageAttachment: false, revision: 0 }),
            (owner) => { if (owner.state.context !== undefined) withComposerContext(rt, owner.state.context, () => options.onSubmit(owner.state.context!)); },
            (owner, path) => { if (owner.state.context !== undefined) withComposerContext(rt, owner.state.context, () => options.onImagePathPaste(owner.state.context!, path)); }),
    };
    registry.main = mainContext(registry, composer, state);
    states.set(registry.main, state);
    registries.set(rt, registry);
    Object.defineProperties(rt, {
        composer: { configurable: true, get: () => activeComposerContext(rt).composer },
        pendingImages: {
            configurable: true,
            get: () => activeComposerContext(rt).pendingImages,
            set: (value: TuiRuntime["pendingImages"]) => { activeComposerContext(rt).pendingImages = value; },
        },
        submitAfterImageAttachment: {
            configurable: true,
            get: () => activeComposerContext(rt).submitAfterImageAttachment,
            set: (value: boolean) => { activeComposerContext(rt).submitAfterImageAttachment = value; },
        },
    });
    initializers.set(registry, options.onCreate);
}

const initializers = new WeakMap<ContextRegistry, (context: TuiComposerContext) => void>();
const states = new WeakMap<TuiComposerContext, ComposerState>();

export function markComposerContextChanged(context: TuiComposerContext): void {
    const state = states.get(context);
    if (state !== undefined && context.isCurrent()) state.revision++;
}

export function withComposerContext<T>(rt: TuiRuntime, context: TuiComposerContext, action: () => T): T {
    const registry = registries.get(rt);
    if (registry === undefined) return action();
    if (!context.isCurrent()) throw new Error("Composer is no longer available");
    const previous = registry.override;
    registry.override = context;
    try { return action(); } finally { registry.override = previous; }
}

export function openComposerContext(rt: TuiRuntime, chat: TuiRightPaneChat): TuiComposerContext {
    const registry = registries.get(rt);
    if (registry === undefined) return legacyContext(rt);
    const owner = registry.sides.open(chat);
    if (owner.state.context !== undefined) return owner.state.context;
    const state = owner.state;
    const context: TuiComposerContext = {
        composer: owner.composer,
        get pendingImages() { return state.pendingImages; },
        set pendingImages(value) { state.pendingImages = value; },
        get submitAfterImageAttachment() { return state.submitAfterImageAttachment; },
        set submitAfterImageAttachment(value) { state.submitAfterImageAttachment = value; },
        signal: owner.signal,
        get revision() { return state.revision + owner.composer.editRevision; },
        isCurrent: () => !owner.signal.aborted && registry.sides.get(chat) === owner && !registry.disposed,
    };
    state.context = context;
    registry.chats.add(chat);
    states.set(context, state);
    initializers.get(registry)?.(context);
    return context;
}

export function mainComposerContext(rt: TuiRuntime): TuiComposerContext {
    return registries.get(rt)?.main ?? legacyContext(rt);
}

export function activeComposerContext(rt: TuiRuntime): TuiComposerContext {
    const registry = registries.get(rt);
    if (registry === undefined) return legacyContext(rt);
    if (registry.override?.isCurrent()) return registry.override;
    const tab = rt.rightPane?.selected;
    if (rt.sidebar?.isFocused() && tab?.kind === "chat") return openComposerContext(rt, tab);
    return registry.main;
}

export function forEachSideComposerContext(rt: TuiRuntime, visit: (context: TuiComposerContext) => void): void {
    const registry = registries.get(rt);
    if (registry === undefined) return;
    for (const chat of registry.chats) {
        const context = registry.sides.get(chat)?.state.context;
        if (context !== undefined) visit(context);
    }
}

export function clientForComposerContext(rt: TuiRuntime, context: TuiComposerContext): TuiAgentClient | undefined {
    const registry = registries.get(rt);
    if (registry === undefined) return undefined;
    if (registry.main === context) return rt.client;
    for (const chat of registry.chats) {
        if (registry.sides.get(chat)?.state.context !== context) continue;
        return rt.hostedSidebar.attachments.find((item) => item.pane.agentId === chat.agentId)?.pane.client;
    }
    return undefined;
}

export function composerContextForClient(rt: TuiRuntime, client: TuiAgentClient): TuiComposerContext | undefined {
    const registry = registries.get(rt);
    if (registry === undefined) return legacyContext(rt);
    if (client === rt.client) return registry.main;
    const attachment = rt.hostedSidebar.attachments.find((item) => item.pane.client === client);
    if (attachment === undefined) return undefined;
    const chat = rt.rightPane.tabs.find((tab): tab is TuiRightPaneChat => tab.kind === "chat" && tab.agentId === attachment.pane.agentId);
    return chat === undefined ? undefined : openComposerContext(rt, chat);
}

export function closeComposerContext(rt: TuiRuntime, chat: TuiRightPaneChat): void {
    const registry = registries.get(rt);
    const owner = registry?.sides.get(chat);
    if (registry === undefined || owner === undefined) return;
    for (const image of owner.state.pendingImages) registry.release(image.requestId);
    owner.state.pendingImages = [];
    registry.chats.delete(chat);
    registry.sides.close(chat);
}

export function resetComposerContexts(rt: TuiRuntime, preserveSidebar = false): void {
    const registry = registries.get(rt);
    if (registry === undefined) return;
    const previous = registry.main;
    registry.mainController.abort();
    for (const image of previous.pendingImages) registry.release(image.requestId);
    registry.mainController = new AbortController();
    const state: ComposerState = { pendingImages: [], submitAfterImageAttachment: false, revision: 0 };
    registry.main = mainContext(registry, previous.composer, state);
    states.set(registry.main, state);
    rt.sidebar?.setFocused(false);
    if (!preserveSidebar) {
        rt.sidebar?.setComposer?.(undefined);
        for (const chat of [...registry.chats]) closeComposerContext(rt, chat);
    }
}

export function disposeComposerContexts(rt: TuiRuntime): void {
    const registry = registries.get(rt);
    if (registry === undefined || registry.disposed) return;
    registry.mainController.abort();
    for (const image of registry.main.pendingImages) registry.release(image.requestId);
    for (const chat of [...registry.chats]) closeComposerContext(rt, chat);
    registry.disposed = true;
    registry.sides.dispose();
}

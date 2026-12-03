import type { RenderContext } from "@opentui/core";
import { createTuiComposer, type TuiComposer } from "./composer.ts";
import { MAX_RIGHT_PANE_TABS, type TuiRightPaneChat } from "./right-pane-state.ts";

export interface TuiRightPaneComposerOwner<State> {
    readonly chat: TuiRightPaneChat;
    readonly composer: TuiComposer;
    readonly state: State;
    readonly signal: AbortSignal;
    apply(action: (owner: TuiRightPaneComposerOwner<State>) => void): boolean;
}

export class TuiRightPaneComposers<State> {
    private readonly owners = new Map<TuiRightPaneChat, TuiRightPaneComposerOwner<State>>();
    private readonly controllers = new Map<TuiRightPaneChat, AbortController>();
    private nextId = 0;
    private disposed = false;

    constructor(
        private readonly renderer: RenderContext,
        private readonly createState: (chat: TuiRightPaneChat) => State,
        private readonly onSubmit: (owner: TuiRightPaneComposerOwner<State>) => void,
        private readonly onImagePathPaste?: (owner: TuiRightPaneComposerOwner<State>, path: string) => void,
    ) {}

    open(chat: TuiRightPaneChat): TuiRightPaneComposerOwner<State> {
        if (this.disposed) throw new Error("Composer registry is disposed");
        const existing = this.owners.get(chat);
        if (existing !== undefined) return existing;
        if (this.owners.size >= MAX_RIGHT_PANE_TABS) throw new Error("Right pane composer limit reached");
        if ([...this.owners.keys()].some((item) => item.id === chat.id)) {
            throw new Error("Chat ID already has a composer");
        }
        const state = this.createState(chat);
        const controller = new AbortController();
        let owner: TuiRightPaneComposerOwner<State>;
        const composer = createTuiComposer(
            this.renderer,
            () => owner.apply(this.onSubmit),
            this.onImagePathPaste === undefined ? undefined
                : (path) => owner.apply((current) => this.onImagePathPaste?.(current, path)),
            `right-pane-composer-${++this.nextId}`,
        );
        composer.placeholder = chat.mention && chat.mention !== chat.agentId
            ? `Message ${chat.mention}…` : "Ask a follow-up question…";
        owner = {
            chat, composer, state, signal: controller.signal,
            apply: (action) => {
                if (controller.signal.aborted || this.owners.get(chat) !== owner) return false;
                action(owner);
                return true;
            },
        };
        this.owners.set(chat, owner);
        this.controllers.set(chat, controller);
        return owner;
    }

    get(chat: TuiRightPaneChat): TuiRightPaneComposerOwner<State> | undefined {
        return this.owners.get(chat);
    }

    close(chat: TuiRightPaneChat): boolean {
        const owner = this.owners.get(chat);
        if (owner === undefined) return false;
        this.owners.delete(chat);
        const controller = this.controllers.get(chat)!;
        this.controllers.delete(chat);
        controller.abort();
        owner.composer.destroy();
        return true;
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const chat of this.owners.keys()) this.close(chat);
    }
}

import type {
    VeraPageCloseTabHandler,
    VeraPageContextProvider,
    VeraPageDesktopContext,
    VeraPageOpenHandler,
    VeraPageOpenQuery,
    VeraPageSearchRequest,
    VeraPageVisitOptions,
} from "../../../src/sdk/page-context.ts";

export class FakeDesktop implements VeraPageDesktopContext {
    provider: VeraPageContextProvider | undefined;
    providerCalls = 0;
    readonly drafts: string[] = [];
    readonly searches: VeraPageSearchRequest[] = [];
    readonly visits: { readonly query: VeraPageOpenQuery; readonly replace: boolean }[] = [];
    openHandler: VeraPageOpenHandler | undefined;
    closeTabHandler: VeraPageCloseTabHandler | undefined;
    private available = false;
    private readonly listeners = new Set<(available: boolean) => void>();

    setContextProvider(provider: VeraPageContextProvider | undefined): void {
        this.provider = provider === undefined ? undefined : () => {
            this.providerCalls++;
            return provider();
        };
    }

    subscribeDraftAvailability(listener: (available: boolean) => void): () => void {
        this.listeners.add(listener);
        listener(this.available);
        return () => { this.listeners.delete(listener); };
    }

    offerDraft(text: string): void {
        this.drafts.push(text);
    }

    async saveFile(_suggestedName: string, _prepare: () => Promise<string>): Promise<"saved" | "cancelled"> {
        return "cancelled";
    }

    async openPage(): Promise<boolean> {
        return false;
    }

    startItemDrag(): boolean {
        return false;
    }

    endItemDrag(): void {}

    setOpenHandler(handler: VeraPageOpenHandler | undefined): void {
        this.openHandler = handler;
    }

    setCloseTabHandler(handler: VeraPageCloseTabHandler | undefined): void {
        this.closeTabHandler = handler;
    }

    recordVisit(query: VeraPageOpenQuery, options?: VeraPageVisitOptions): void {
        this.visits.push({ query, replace: options?.replace === true });
    }

    readonly focusModes: boolean[] = [];

    setFocusMode(on: boolean): boolean {
        this.focusModes.push(on);
        return true;
    }

    private readonly focusEndListeners = new Set<() => void>();

    subscribeFocusEnd(listener: () => void): () => void {
        this.focusEndListeners.add(listener);
        return () => { this.focusEndListeners.delete(listener); };
    }

    endFocus(): void {
        for (const listener of this.focusEndListeners) listener();
    }

    openSearch(request: VeraPageSearchRequest): boolean {
        this.searches.push(request);
        return true;
    }

    setDraftAvailable(available: boolean): void {
        this.available = available;
        for (const listener of this.listeners) listener(available);
    }

    get listenerCount(): number {
        return this.listeners.size;
    }
}

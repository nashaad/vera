import type {
    VeraAnnexCloseTabHandler,
    VeraAnnexContextProvider,
    VeraAnnexDesktopContext,
    VeraAnnexOpenHandler,
    VeraAnnexOpenQuery,
    VeraAnnexSearchRequest,
    VeraAnnexVisitOptions,
} from "../../../src/sdk/annex-page-context.ts";

export class FakeDesktop implements VeraAnnexDesktopContext {
    provider: VeraAnnexContextProvider | undefined;
    providerCalls = 0;
    readonly drafts: string[] = [];
    readonly searches: VeraAnnexSearchRequest[] = [];
    readonly visits: { readonly query: VeraAnnexOpenQuery; readonly replace: boolean }[] = [];
    openHandler: VeraAnnexOpenHandler | undefined;
    closeTabHandler: VeraAnnexCloseTabHandler | undefined;
    private available = false;
    private readonly listeners = new Set<(available: boolean) => void>();

    setContextProvider(provider: VeraAnnexContextProvider | undefined): void {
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

    setOpenHandler(handler: VeraAnnexOpenHandler | undefined): void {
        this.openHandler = handler;
    }

    setCloseTabHandler(handler: VeraAnnexCloseTabHandler | undefined): void {
        this.closeTabHandler = handler;
    }

    recordVisit(query: VeraAnnexOpenQuery, options?: VeraAnnexVisitOptions): void {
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

    openSearch(request: VeraAnnexSearchRequest): boolean {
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

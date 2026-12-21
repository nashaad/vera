import type { VeraPageTarget } from "./page-open.ts";

export interface VeraPageContextItem {
    readonly label: string;
    readonly text: string;
}

export type VeraPageOpenQuery = Readonly<Record<string, string>>;

export interface VeraPageOpenRequest {
    // True when Back or Forward returns to a place the page recorded with recordVisit: show it in the current view.
    readonly history: boolean;
}

export interface VeraPageVisitOptions {
    readonly replace?: boolean;
}

// Answers whether the page showed what the query names.
export type VeraPageOpenHandler = (query: VeraPageOpenQuery, request: VeraPageOpenRequest) => boolean | Promise<boolean>;

// Answers whether the page closed one of its own tabs.
export type VeraPageCloseTabHandler = () => boolean | Promise<boolean>;

export interface VeraPageSearchRequest {
    // A tab of the desktop's search palette, such as "notes".
    readonly tab: string;
    readonly query?: string;
    // Settings the tab reads, such as Notes' method, sort and tag.
    readonly options?: Readonly<Record<string, string>>;
}

export type VeraPageContextProvider = () => VeraPageContextItem | undefined | Promise<VeraPageContextItem | undefined>;

export interface VeraPageDraggedItem {
    readonly type: string;
    readonly id: string;
}

export interface VeraPageDesktopContext {
    setContextProvider(provider: VeraPageContextProvider | undefined): void;
    subscribeDraftAvailability(listener: (available: boolean) => void): () => void;
    offerDraft(text: string): void;
    saveFile(suggestedName: string, prepare: () => Promise<string>): Promise<"saved" | "cancelled">;
    openPage(target: VeraPageTarget): Promise<boolean>;
    startItemDrag(event: DragEvent, item: VeraPageDraggedItem): boolean;
    endItemDrag(event: DragEvent): void;
    // The desktop asks the page to show something, with the same query a page link would carry.
    // A request that arrives before a handler is set waits for one.
    setOpenHandler(handler: VeraPageOpenHandler | undefined): void;
    // Close Tab (Cmd+W) while the page has focus asks this first; false lets the desktop close its own tab.
    setCloseTabHandler(handler: VeraPageCloseTabHandler | undefined): void;
    // Adds the place the page now shows, named by the query an open handler takes, to the desktop's Back and Forward.
    // replace updates the current entry instead, as when the page restores where it was.
    recordVisit(query: VeraPageOpenQuery, options?: VeraPageVisitOptions): void;
    // Opens the desktop's search palette on a tab. False when the desktop is not listening.
    openSearch(request: VeraPageSearchRequest): boolean;
    // Hides the desktop's sidebars so the page has the window to itself, or brings them back. False when the desktop is not listening.
    setFocusMode(on: boolean): boolean;
    // Called when the user shows a sidebar the focus mode hid, which ends the mode without the page asking.
    subscribeFocusEnd(listener: () => void): () => void;
}

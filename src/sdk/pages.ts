import type { VeraPageDesktopContext } from "./page-context.ts";
import type { VeraExtensionStorage } from "./extensions.ts";
import type { JsonValue } from "./hooks.ts";

export type { VeraPageContextItem, VeraPageContextProvider, VeraPageDesktopContext, VeraPageDraggedItem } from "./page-context.ts";
export type { VeraPageArea } from "./page-open.ts";

/** One top-level markdown block. Each list item is its own `list_item` block. */
export interface VeraMarkdownBlock {
    readonly kind: string;
    readonly text: string;
    /** Raw HTML in the source is escaped and unsafe link schemes are dropped. */
    readonly html: string;
}

export type VeraPageRouteHandler = (
    request: Request,
    url: URL,
) => Response | Promise<Response>;

export interface VeraEditorPage {
    readonly extensionId: string;
    readonly pageId: string;
    readonly title: string;
}

export interface VeraEditorPageListOptions {
    readonly offset?: number;
    readonly limit?: number;
}

export interface VeraEditorPageBatch {
    readonly pages: readonly VeraEditorPage[];
    readonly nextOffset: number | null;
}

/** What a page's `server` module receives inside the page server process. */
export interface VeraPageApi {
    readonly extensionId: string;
    readonly pageId: string;
    readonly storage: VeraExtensionStorage;
    readonly editors: {
        list(options?: VeraEditorPageListOptions): VeraEditorPageBatch;
    };
    /** Serves `<page>/api/<path>`. Requests other than GET must come from the page itself. */
    route(path: string, handler: VeraPageRouteHandler): void;
    markdownBlocks(markdown: string): readonly VeraMarkdownBlock[];
    readonly host: VeraPageHost;
}

export interface VeraPageHost {
    /** Rejects with the handler's error message, or after 30 seconds without a signal. */
    request(name: string, payload?: JsonValue, signal?: AbortSignal): Promise<JsonValue>;
    call(extensionId: string, name: string, payload?: JsonValue, signal?: AbortSignal): Promise<JsonValue>;
}

export interface VeraPageModule {
    activatePage(page: VeraPageApi): void | Promise<void>;
}

/** What a page's `browser` module's `mount(root, context)` receives. */
export interface VeraPageBrowserContext {
    /** Absolute path prefix for this page's routes, ending in `/`. */
    readonly api: string;
    /** This page's own path, for links within it. */
    readonly page: string;
    readonly desktop: VeraPageDesktopContext;
}

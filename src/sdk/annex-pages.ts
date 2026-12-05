import type { VeraAnnexDesktopContext } from "./annex-page-context.ts";
import type { VeraExtensionStorage } from "./extensions.ts";
import type { JsonValue } from "./hooks.ts";

export type { VeraAnnexContextItem, VeraAnnexContextProvider, VeraAnnexDesktopContext, VeraAnnexDraggedItem } from "./annex-page-context.ts";
export type { VeraPageArea } from "./annex-page-open.ts";

/** One top-level markdown block. Each list item is its own `list_item` block. */
export interface VeraMarkdownBlock {
    readonly kind: string;
    readonly text: string;
    /** Raw HTML in the source is escaped and unsafe link schemes are dropped. */
    readonly html: string;
}

export type VeraAnnexRouteHandler = (
    request: Request,
    url: URL,
) => Response | Promise<Response>;

export interface VeraAnnexEditorPage {
    readonly extensionId: string;
    readonly pageId: string;
    readonly title: string;
}

export interface VeraAnnexEditorPageListOptions {
    readonly offset?: number;
    readonly limit?: number;
}

export interface VeraAnnexEditorPageBatch {
    readonly pages: readonly VeraAnnexEditorPage[];
    readonly nextOffset: number | null;
}

/** What a page's `server` module receives inside the annex process. */
export interface VeraAnnexPageApi {
    readonly extensionId: string;
    readonly pageId: string;
    readonly storage: VeraExtensionStorage;
    readonly editors: {
        list(options?: VeraAnnexEditorPageListOptions): VeraAnnexEditorPageBatch;
    };
    /** Serves `<page>/api/<path>`. Requests other than GET must come from the page itself. */
    route(path: string, handler: VeraAnnexRouteHandler): void;
    markdownBlocks(markdown: string): readonly VeraMarkdownBlock[];
    readonly host: VeraAnnexPageHost;
}

export interface VeraAnnexPageHost {
    /** Rejects with the handler's error message, or after 30 seconds without a signal. */
    request(name: string, payload?: JsonValue, signal?: AbortSignal): Promise<JsonValue>;
    call(extensionId: string, name: string, payload?: JsonValue, signal?: AbortSignal): Promise<JsonValue>;
}

export interface VeraAnnexPageModule {
    activatePage(page: VeraAnnexPageApi): void | Promise<void>;
}

/** What a page's `browser` module's `mount(root, context)` receives. */
export interface VeraAnnexBrowserContext {
    /** Absolute path prefix for this page's routes, ending in `/`. */
    readonly api: string;
    /** This page's own path, for links within it. */
    readonly page: string;
    readonly desktop: VeraAnnexDesktopContext;
}

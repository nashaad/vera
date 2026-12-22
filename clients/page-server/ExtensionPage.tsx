import { useEffect, useRef, useState } from "react";

import type { VeraPageBrowserContext } from "../../src/sdk/pages.ts";
import { PageServerChrome } from "./App.tsx";
import { setupDesktopPageContext } from "./desktop-page-context.ts";
import { readPageLayout, type PageLayout } from "./page-layout.ts";

interface BrowserPageModule {
    mount?(root: HTMLElement, context: VeraPageBrowserContext): void | (() => void);
}

// Set once the page list answers, with the layout or undefined for the column.
interface LayoutLookup {
    readonly layout: PageLayout | undefined;
}

export function ExtensionPageApp({ path }: { readonly path: string }) {
    const rootRef = useRef<HTMLDivElement>(null);
    const [failure, setFailure] = useState<string | undefined>();
    const [lookup, setLookup] = useState<LayoutLookup | undefined>();
    const layout = lookup?.layout;

    useEffect(() => {
        let live = true;
        void readPageLayout(path).then((found) => {
            if (live) setLookup({ layout: found });
        });
        return () => {
            live = false;
        };
    }, [path]);

    // The module mounts once, into its final container, after the layout is known.
    useEffect(() => {
        const root = rootRef.current;
        if (root === null || lookup === undefined) return;
        let unmount: (() => void) | undefined;
        let cancelled = false;
        const bridge = setupDesktopPageContext();
        // A runtime URL keeps the bundler from trying to resolve the page module.
        const source = `${path}/page.js`;
        void (import(/* @vite-ignore */ source) as Promise<BrowserPageModule>)
            .then((module) => {
                if (cancelled) return;
                if (typeof module.mount !== "function") {
                    setFailure("This page has no mount function.");
                    return;
                }
                const result = module.mount(root, { api: `${path}/api/`, page: path, desktop: bridge.desktop });
                if (typeof result === "function") unmount = result;
            })
            .catch((error: unknown) => {
                if (!cancelled) {
                    setFailure(error instanceof Error ? error.message : String(error));
                }
            });
        return () => {
            cancelled = true;
            bridge.dispose();
            unmount?.();
        };
    }, [path, lookup]);

    return (
        <div className={layout === "full" ? "page page-full" : "page"}>
            <PageServerChrome page={path} onHome={() => window.location.assign(path)} />
            {failure === undefined
                ? undefined
                : <p className="note">The page failed to load: {failure}</p>}
            <div ref={rootRef} className={layout === "full" ? "page-body" : undefined} />
        </div>
    );
}

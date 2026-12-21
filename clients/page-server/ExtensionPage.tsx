import { useEffect, useRef, useState } from "react";

import type { VeraPageBrowserContext } from "../../src/sdk/pages.ts";
import { PageServerChrome } from "./App.tsx";
import { setupDesktopPageContext } from "./desktop-page-context.ts";

interface BrowserPageModule {
    mount?(root: HTMLElement, context: VeraPageBrowserContext): void | (() => void);
}

export function ExtensionPageApp({ path }: { readonly path: string }) {
    const rootRef = useRef<HTMLDivElement>(null);
    const [failure, setFailure] = useState<string | undefined>();

    useEffect(() => {
        const root = rootRef.current;
        if (root === null) return;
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
    }, [path]);

    return (
        <div className="page">
            <PageServerChrome page={path} onHome={() => window.location.assign(path)} />
            {failure === undefined
                ? undefined
                : <p className="note">The page failed to load: {failure}</p>}
            <div ref={rootRef} />
        </div>
    );
}

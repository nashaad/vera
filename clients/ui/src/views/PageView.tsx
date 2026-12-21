import { pageAt } from "../browser/address.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { usePageTabPath, usePageTabReload } from "../pagepane/store.ts";
import { usePaneTab, usePublishTabTitle } from "../workbench/tab-context.tsx";
import type { ViewProps } from "./env.tsx";
import { PageFrame } from "./PageFrame.tsx";

interface PageViewProps extends ViewProps {
    // The page server path of the page this pane is for; a tab shows it bare until something opens it on a query.
    readonly path: string;
}

// One tab of an extension page's own pane: the Browser's frame, held to that one page.
export function PageView({ path, visible }: PageViewProps) {
    const tab = usePaneTab();
    const shown = usePageTabPath(tab);
    return <PageFrame path={path} visible={visible} restart={usePageTabReload(tab)} {...(shown === undefined ? {} : { shown })} />;
}

export function GenericPageView({ visible }: ViewProps) {
    const tab = usePaneTab();
    const shown = usePageTabPath(tab);
    const { pageServer, retainedPageServer } = usePageLinks();
    const page = shown === undefined ? undefined : pageAt(shown, (pageServer ?? retainedPageServer)?.pages ?? []);
    usePublishTabTitle(shown === undefined ? undefined : page?.label ?? shown);
    if (shown === undefined) return null;
    return <PageFrame path={page?.path ?? shown.replace(/[?#].*$/, "")} shown={shown} visible={visible} allowUnlisted restart={usePageTabReload(tab)} />;
}

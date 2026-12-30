import { useCallback, useEffect, useRef, useState } from "react";

import { LibraryShapeIcon, PageIcon, PinIcon } from "../components/Icons.tsx";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import {
    FIRST_LOAD, LOAD_CAP, itemPageKey, libraryItemKey, nextLimit, pageKey, pagePathWithQuery, sameTab, slotsByPage, tabPage,
    type LibraryTab,
} from "../pagepane/library-cards.ts";
import { canPinPage, libraryPages } from "../pagepane/library.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import type { PageServerLink } from "../pagepane/links.ts";
import type { DesktopBridge, LibraryItem, LibraryItemsAnswer, ServedPage } from "../protocol/bridge.ts";
import { togglePagePin, usePinnedPages } from "../state/usePins.ts";
import { LibraryCard } from "./LibraryCard.tsx";
import { LibraryTabs } from "./LibraryTabs.tsx";
import { PageTitleRow, TitledPage } from "./TitledPage.tsx";

// What the open sub-tab holds; dropped when the sub-tab changes or the Library hides.
interface Loaded {
    readonly url: string;
    readonly items: readonly LibraryItem[];
    readonly total: number;
    readonly failed: LibraryItemsAnswer["failed"];
}

// A tab whose page is no longer served, or Starred when no page declares star, shows Recents.
// The stored choice is kept, so the tab comes back if the page does.
function resolveTab(tab: LibraryTab, pages: readonly ServedPage[]): LibraryTab {
    if (tab === "starred") return pages.some((page) => page.library?.star !== undefined) ? tab : "recents";
    if (typeof tab === "string") return tab;
    return pages.some((page) => pageKey(page) === tab.page) ? tab : "recents";
}

function emptyMessage(tab: LibraryTab, pageLabel: string | undefined): string {
    if (tab === "recents") return "Nothing in your Library yet.";
    if (tab === "starred") return "Nothing starred yet.";
    return `No ${pageLabel ?? ""} items yet.`;
}

// Pages that extensions keep work in: tiles to make something new, sub-tabs, and a card per item.
export function LibraryPage() {
    const links = usePageLinks();
    const { pageServer } = links;
    // The Library fills the window, so what it opens takes the center rather than a pane beside it.
    const open = (link: PageServerLink) => links.open(link, "center");
    const pages = libraryPages(pageServer?.pages ?? []);
    const pinnedPages = usePinnedPages(pages.some(canPinPage));
    const [tab, setTab] = useState<LibraryTab>("recents");
    const [limit, setLimit] = useState(FIRST_LOAD);
    const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
    const [loadFailure, setLoadFailure] = useState(false);
    const [retry, setRetry] = useState(0);
    const [confirming, setConfirming] = useState<LibraryItem | undefined>(undefined);
    const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
    const [menuFor, setMenuFor] = useState<string | undefined>(undefined);
    const request = useRef(0);

    const activeTab = resolveTab(tab, pages);
    const showStarred = pages.some((page) => page.library?.star !== undefined);
    const activeKey = tabPage(activeTab);
    const activePage = pages.find((page) => pageKey(page) === activeKey);
    const pageReadable = activePage?.library?.items !== undefined;
    const readable = pages.some((page) => page.library?.items !== undefined);
    const slots = slotsByPage(pages);
    const slotOf = (page: ServedPage): number => slots.get(pageKey(page)) ?? 0;
    const pageOf = (item: LibraryItem): ServedPage | undefined => pages.find((page) => pageKey(page) === itemPageKey(item));

    useEffect(() => {
        const bridge = window.veraDesktop as DesktopBridge | undefined;
        if (bridge === undefined || !readable) return;
        if (activeKey !== undefined && !pageReadable) return;
        const mine = ++request.current;
        setLoadFailure(false);
        void bridge.readLibraryItems({
            limit,
            ...(activeKey === undefined ? {} : { page: activeKey }),
            ...(activeTab === "starred" ? { starred: true } : {}),
        }).then((answer) => {
            if (mine !== request.current) return;
            if (!answer.ok) {
                setLoadFailure(true);
                return;
            }
            setLoaded({ url: answer.url, items: answer.items, total: answer.total, failed: answer.failed });
        }, () => {
            if (mine === request.current) setLoadFailure(true);
        });
    }, [activeKey, activeTab, limit, retry, readable, pageReadable]);

    useEffect(() => () => {
        request.current += 1;
    }, []);

    const chooseTab = useCallback((next: LibraryTab) => {
        if (sameTab(next, activeTab)) return;
        request.current += 1;
        setTab(next);
        setLimit(FIRST_LOAD);
        setLoaded(undefined);
        setErrors({});
        setMenuFor(undefined);
    }, [activeTab]);

    const openItem = (item: LibraryItem) => {
        const page = pageOf(item);
        if (page !== undefined) open({ page, path: pagePathWithQuery(page.path, item.query) });
    };
    const fail = (item: LibraryItem, message: string) => setErrors((current) => ({ ...current, [libraryItemKey(item)]: message }));
    // After a failed action the item's real state is unknown (a timed-out delete may have run), so the list is read again.
    const failAction = (item: LibraryItem, message: string) => {
        fail(item, message);
        setRetry((count) => count + 1);
    };
    const toggleMenu = (item: LibraryItem) => {
        const key = libraryItemKey(item);
        setMenuFor(menuFor === key ? undefined : key);
    };
    const askDelete = (item: LibraryItem) => {
        setMenuFor(undefined);
        setConfirming(item);
    };

    const toggleStar = async (item: LibraryItem) => {
        const bridge = window.veraDesktop as DesktopBridge | undefined;
        if (bridge === undefined) return;
        const starred = item.starred !== true;
        const result = await bridge.libraryItemAction({ page: itemPageKey(item), id: item.id, action: starred ? "star" : "unstar" }).catch(() => undefined);
        if (result === undefined || !result.ok) {
            failAction(item, "Couldn't change the star.");
            return;
        }
        setLoaded((current) => {
            if (current === undefined) return current;
            if (activeTab === "starred" && !starred) {
                return { ...current, items: current.items.filter((other) => libraryItemKey(other) !== libraryItemKey(item)), total: current.total - 1 };
            }
            return { ...current, items: current.items.map((other) => (libraryItemKey(other) === libraryItemKey(item) ? { ...other, starred } : other)) };
        });
    };

    const deleteItem = async (item: LibraryItem) => {
        setConfirming(undefined);
        const bridge = window.veraDesktop as DesktopBridge | undefined;
        if (bridge === undefined) return;
        const result = await bridge.libraryItemAction({ page: itemPageKey(item), id: item.id, action: "delete" }).catch(() => undefined);
        if (result === undefined || !result.ok) {
            failAction(item, "Couldn't delete this.");
            return;
        }
        setLoaded((current) => current === undefined ? current : { ...current, items: current.items.filter((other) => libraryItemKey(other) !== libraryItemKey(item)), total: current.total - 1 });
    };

    const now = Date.now();
    const items = loaded?.items ?? [];
    const failedLabels = (loaded?.failed ?? []).map((failed) => pages.find((page) => page.extensionId === failed.extensionId && page.pageId === failed.pageId)?.label ?? failed.pageId);
    // A page without items is shown as one card under its own tab. A pinnable one is also on Recents.
    const pageCards = pages.filter((page) => page.library?.items === undefined
        && (pageKey(page) === activeKey || (activeTab === "recents" && canPinPage(page))));
    const tilePages = pages.filter((page) => page.library?.new !== undefined && (activeKey === undefined || pageKey(page) === activeKey));
    const showEmpty = loaded !== undefined && items.length === 0 && pageCards.length === 0 && !loadFailure && pages.length > 0;
    const showMore = loaded !== undefined && items.length < loaded.total;
    const retryLoad = () => setRetry((count) => count + 1);

    return (
        <TitledPage className="library-page">
            <PageTitleRow title="Library" />
            {pages.length === 0 ? <p data-library-empty>No pages are in the Library yet.</p> : null}
            {pages.length === 0 ? null : <LibraryTabs pages={pages} activeTab={activeTab} showStarred={showStarred} onChoose={chooseTab} />}
            {tilePages.length === 0 ? null : (
                <section className="library-new" data-library-new>
                    <h2 className="library-label">Make something new</h2>
                    <div className="library-tiles">
                        {tilePages.map((page) => (
                            <button
                                key={page.path}
                                type="button"
                                className="library-tile"
                                data-library-new-page={page.path}
                                onClick={() => open({ page, path: pagePathWithQuery(page.path, page.library?.new?.query ?? {}) })}
                            >
                                <span className="library-tile-icon" data-slot={slotOf(page)}><LibraryShapeIcon className="library-tile-glyph" slot={slotOf(page)} /></span>
                                <span className="library-tile-label">{page.library?.new?.label}</span>
                            </button>
                        ))}
                    </div>
                </section>
            )}
            {activePage === undefined || activePage.library?.items === undefined ? null : (
                <p className="library-note">
                    <button type="button" className="library-retry" data-library-open-page={activePage.path} onClick={() => open({ page: activePage, path: activePage.path })}>Open {activePage.label}</button>
                    {canPinPage(activePage) ? (
                        <button type="button" className="library-retry library-pin-link" data-library-pin={activePage.path} onClick={() => togglePagePin(pageKey(activePage))}>
                            {pinnedPages.includes(pageKey(activePage)) ? "Unpin from sidebar" : "Pin to sidebar"}
                        </button>
                    ) : null}
                </p>
            )}
            {failedLabels.map((label) => (
                <p key={label} className="library-note" data-library-failed>
                    Couldn't load {label}. <button type="button" className="library-retry" onClick={retryLoad}>Retry</button>
                </p>
            ))}
            {loadFailure ? (
                <p className="library-note" data-library-failed>
                    Couldn't load the Library. <button type="button" className="library-retry" onClick={retryLoad}>Retry</button>
                </p>
            ) : null}
            <div className="library-grid" data-library-cards>
                {pageCards.map((page) => (
                    <PageCard
                        key={page.path}
                        page={page}
                        pinned={pinnedPages.includes(pageKey(page))}
                        onOpen={() => open({ page, path: page.path })}
                    />
                ))}
                {items.map((item) => {
                    const page = pageOf(item);
                    const key = libraryItemKey(item);
                    return (
                        <LibraryCard
                            key={key}
                            item={item}
                            slot={page === undefined ? undefined : slotOf(page)}
                            canStar={page?.library?.star !== undefined}
                            canDelete={page?.library?.delete !== undefined}
                            now={now}
                            menuOpen={menuFor === key}
                            error={errors[key]}
                            onOpen={() => openItem(item)}
                            onStar={() => void toggleStar(item)}
                            onToggleMenu={() => toggleMenu(item)}
                            onCloseMenu={() => setMenuFor(undefined)}
                            onDelete={() => askDelete(item)}
                        />
                    );
                })}
            </div>
            {showEmpty ? <p className="library-note" data-library-empty>{emptyMessage(activeTab, activePage?.label)}</p> : null}
            {showMore ? <ShowMore limit={limit} onMore={() => setLimit(nextLimit(limit))} /> : null}
            {confirming === undefined ? null : (
                <OverlaySheet
                    title="Delete this item?"
                    onClose={() => setConfirming(undefined)}
                    name="delete-library-item"
                    prompt
                    foot={(
                        <>
                            <button type="button" className="session-button" onClick={() => setConfirming(undefined)}>Cancel</button>
                            <button type="button" className="session-button session-button-primary session-sheet-action" data-library-confirm-delete onClick={() => void deleteItem(confirming)}>Delete</button>
                        </>
                    )}
                >
                    <p>{`"${confirming.title}" will be deleted. This can't be undone.`}</p>
                </OverlaySheet>
            )}
        </TitledPage>
    );
}

function PageCard({ page, pinned, onOpen }: { readonly page: ServedPage; readonly pinned: boolean; readonly onOpen: () => void }) {
    const pinLabel = pinned ? `Unpin ${page.label} from sidebar` : `Pin ${page.label} to sidebar`;
    return (
        <div className="library-card-wrap" data-pinned={pinned || undefined}>
            <button type="button" className="library-card library-card-page" data-library-page={page.path} onClick={onOpen}>
                <span className="library-frame"><PageIcon className="library-icon" /></span>
                <span className="library-card-title">{page.label}</span>
                {page.about === undefined ? null : <span className="library-card-meta">{page.about}</span>}
            </button>
            {canPinPage(page) ? (
                <div className="library-actions">
                    <button type="button" className="library-action" data-library-pin={page.path} aria-pressed={pinned} aria-label={pinLabel} title={pinLabel} onClick={() => togglePagePin(pageKey(page))}>
                        <PinIcon className="library-action-icon" />
                    </button>
                </div>
            ) : null}
        </div>
    );
}

function ShowMore({ limit, onMore }: { readonly limit: number; readonly onMore: () => void }) {
    if (limit >= LOAD_CAP) return <p className="library-note" data-library-cap>Showing the newest {LOAD_CAP}</p>;
    return <button type="button" className="library-more" data-library-more-items onClick={onMore}>Show more</button>;
}

import { useEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";

import { MAX_TABS } from "../layout/model.ts";
import { useRouter } from "../pages/router.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { revealContainer } from "../workbench/reveal.ts";
import { placeBrowserPages } from "./adoption.ts";
import { nativeCommand } from "./native.ts";
import { BROWSER_STATE_CHANGED } from "./native-types.ts";
import { BROWSER_CONTAINER, newBrowserTabId } from "./open.ts";
import { reconcile, type ReconcilePlan } from "./reconcile.ts";
import { browserSlots, CONTAINER_SLOT, useSlotStore } from "./slots.ts";

const POLL_MS = 500;

function hasWork(plan: ReconcilePlan): boolean {
    return plan.closeSlots.length + plan.adopt.length + plan.closePages.length + plan.dropSlots.length > 0;
}

// Keeps Browser tabs and the shell's pages one to one, including popups.
export function BrowserSync() {
    const workbench = useWorkbench();
    const { layout, dispatch } = workbench;
    const saved = useRouter().workbench.layout;
    const latest = useRef(workbench);
    latest.current = workbench;
    const store = useSlotStore();
    const queue = useRef<Promise<void>>(Promise.resolve());

    const placed = layout.containers.find((container) => container.id === BROWSER_CONTAINER);
    const inPane = placed !== undefined && placed.shown && placed.location === "rightPane";
    const tabs = [...saved.panes.center.tabs, ...saved.panes.rightPane.tabs].filter((tab) => tab.container === BROWSER_CONTAINER);
    const tabKey = tabs.map((tab) => tab.id).join(" ");
    const live = useMemo(() => [
        ...(tabKey === "" ? [] : tabKey.split(" ")),
        ...(placed !== undefined && placed.shown && placed.location !== "rightPane" ? [CONTAINER_SLOT] : []),
    ], [tabKey, placed]);
    const capacity = {
        center: Math.max(0, layout.centerLimit - layout.paneTotals.center),
        rightPane: Math.max(0, MAX_TABS - layout.paneTotals.rightPane),
    };
    const room = inPane && placed !== undefined
        ? Math.max(0, Math.min((placed.maxTabs ?? MAX_TABS) - placed.tabCount, capacity.center + capacity.rightPane))
        : 0;

    const run = async (): Promise<void> => {
        const held = browserSlots.get();
        if (held.native === undefined || held.claims > 0) return;
        const bound: Record<string, number | undefined> = {};
        for (const [key, slot] of held.slots) bound[key] = slot.page;
        const plan = reconcile({
            live,
            bound,
            pages: held.native.tabs.map((page) => page.id),
            active: held.native.active,
            room,
        });
        if (!hasWork(plan)) return;
        browserSlots.claim();
        try {
            if (plan.closeSlots.length > 0) {
                for (const key of plan.closeSlots) {
                    if (key === CONTAINER_SLOT) browserSlots.unbind(key);
                    else flushSync(() => latest.current.dispatch({ type: "closeTab", tab: key, automatic: true }));
                }
                browserSlots.drop(plan.dropSlots.filter((key) => key !== CONTAINER_SLOT || !live.includes(CONTAINER_SLOT)));
                return;
            }
            for (const page of plan.closePages) {
                const state = await nativeCommand("close", page);
                if (state === undefined || state.tabs.some((tab) => tab.id === page)) return;
            }
            if (plan.closePages.length > 0) return;
            const areas = Object.fromEntries(
                (["center", "rightPane"] as const).flatMap((area) => saved.panes[area].tabs.map((tab) => [tab.id, area])),
            );
            for (const { page, area } of placeBrowserPages(plan.adopt, held.native.tabs, bound, areas, capacity)) {
                const id = newBrowserTabId();
                flushSync(() => latest.current.dispatch({ type: "openTab", container: BROWSER_CONTAINER, tab: id, area, automatic: true }));
                if (latest.current.layout.panes[area].tabs.some((tab) => tab.id === id)) browserSlots.bind(id, page);
                else {
                    await nativeCommand("close", page);
                    return;
                }
            }
            browserSlots.drop(plan.dropSlots.filter((key) => key !== CONTAINER_SLOT || !live.includes(CONTAINER_SLOT)));
        } finally {
            browserSlots.release();
        }
    };
    const runRef = useRef(run);
    runRef.current = run;
    const sync = (): Promise<void> => {
        queue.current = queue.current.then(() => runRef.current(), () => runRef.current());
        return queue.current;
    };
    const syncRef = useRef(sync);
    syncRef.current = sync;

    useEffect(() => {
        void syncRef.current();
    }, [store, live, room, capacity.center, capacity.rightPane]);

    useEffect(() => {
        void nativeCommand("state");
    }, []);

    const polling = live.length > 0;
    useEffect(() => {
        if (!polling) return;
        const timer = window.setInterval(() => void nativeCommand("state"), POLL_MS);
        return () => window.clearInterval(timer);
    }, [polling]);

    useEffect(() => window.veraDesktop?.onEvent((event) => {
        if (event.type !== "command") return;
        if (event.id === BROWSER_STATE_CHANGED) {
            void nativeCommand("state");
            return;
        }
        if (event.id !== "browser.reveal") return;
        void (async () => {
            await nativeCommand("state");
            await syncRef.current();
            const held = browserSlots.get();
            const shown = [...held.slots].find(([, slot]) => slot.page !== undefined && slot.page === held.native?.active)?.[0];
            if (shown !== undefined && shown !== CONTAINER_SLOT) latest.current.dispatch({ type: "activateTab", tab: shown });
            else revealContainer(latest.current, BROWSER_CONTAINER);
        })();
    }), []);

    return null;
}

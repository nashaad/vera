import { useEffect, useRef } from "react";

import { showTarget } from "../commands/show-target.ts";
import { PILL_DONE, usePillRequests } from "../composer/slash/pillRequests.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { promptShown } from "../overlays/sheetStack.ts";
import type { ModelControls } from "./controls.ts";
import { EffortPill } from "./EffortPill.tsx";
import { ModelPill } from "./ModelPill.tsx";
import { rememberModelBrowser, rememberSessionChoice, takeModelPick } from "./browser/navigation.ts";
import { useRouter } from "../pages/router.tsx";
import { OPEN_MODEL_DEFAULTS_EVENT, type OpenModelDefaultsDetail } from "./open-defaults.ts";
import type { BrowserTab } from "./browser/rows.ts";

export interface ModelPillsProps {
    readonly controls: ModelControls;
    readonly originRoute?: import("../pages/routes.ts").HomeRoute | import("../pages/routes.ts").SessionRoute;
}

// The model and effort pills at the end of the composer bar.
export function ModelPills({ controls, originRoute }: ModelPillsProps) {
    const { run } = useWorkbench();
    const root = useRef<HTMLSpanElement>(null);
    const { route: currentRoute } = useRouter();
    const route = originRoute ?? currentRoute;
    useEffect(() => {
        if (currentRoute.kind === "session" && route.kind === "session" && currentRoute.agentId === route.agentId) rememberSessionChoice(route, controls.choice);
    }, [currentRoute, route, controls.choice]);
    const open = (tab: BrowserTab, setup?: OpenModelDefaultsDetail, provider?: string): void => {
        rememberModelBrowser(route, controls.choice, tab, setup, provider);
        showTarget("settings.models", run);
    };
    useEffect(() => {
        if (!controls.enabled) return;
        const choice = takeModelPick(route);
        if (choice !== undefined) controls.actions.pick(choice);
    }, [controls, route]);
    useEffect(() => {
        const openDefaults = (event: Event): void => {
            const detail = (event as CustomEvent<OpenModelDefaultsDetail>).detail;
            if (typeof detail?.requestId !== "string") return;
            open("Defaults", detail);
        };
        const session = root.current?.closest(".session-page");
        session?.addEventListener(OPEN_MODEL_DEFAULTS_EVENT, openDefaults);
        return () => session?.removeEventListener(OPEN_MODEL_DEFAULTS_EVENT, openDefaults);
    }, [route, controls]);
    usePillRequests("models", () => {
        if (promptShown()) return PILL_DONE;
        if (controls.settings === undefined) return { done: false, message: "The models have not loaded yet" };
        open("All models");
        return PILL_DONE;
    });
    return (
        <span ref={root} className="model-pills" data-enabled={controls.enabled}>
            <ModelPill controls={controls} onBrowse={(provider) => open("All models", undefined, provider)} />
            <EffortPill controls={controls} />
        </span>
    );
}

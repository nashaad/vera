import { useCallback, useMemo, useRef, useState } from "react";

import { ChevronDownIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { resolveModelArgument } from "../composer/slash/args.ts";
import { PILL_DONE, usePillRequests } from "../composer/slash/pillRequests.ts";
import { useMenuDismiss } from "../composer/useMenuDismiss.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { modelName, shortModelName } from "./catalog.ts";
import type { ModelControls } from "./controls.ts";
import { ModelMenu } from "./ModelMenu.tsx";
import { providerLabel, sharedNameProvider } from "./menuRows.ts";
import { createRecentModelLoader } from "./recent.ts";

export interface ModelPillProps {
    readonly controls: ModelControls;
    readonly onBrowse: (provider?: string) => void;
}

// The model the session runs, or New Chat will start with, and the menu that changes it.
export function ModelPill({ controls, onBrowse }: ModelPillProps) {
    const [open, setOpen] = useState(false);
    const { listAgents } = useViewEnvironment();
    const loadRecent = useMemo(() => createRecentModelLoader(listAgents), [listAgents]);
    // A search typed after /model; the menu opens with it filled in.
    const [query, setQuery] = useState("");
    const root = useRef<HTMLDivElement>(null);
    const close = useCallback(() => {
        const active = root.current?.ownerDocument.activeElement;
        // Focusout clears selection tracking before the menu is detached.
        if (active instanceof HTMLElement && root.current?.querySelector(".model-menu")?.contains(active)) active.blur();
        setOpen(false);
    }, []);
    usePillRequests("model", (argument) => {
        if (!controls.enabled || controls.settings === undefined) return { done: false, message: "The model cannot be changed right now" };
        const resolved = argument.trim().length === 0 ? undefined : resolveModelArgument(controls.settings, argument);
        if (resolved?.kind === "pick") {
            controls.actions.pick(resolved.choice);
            return PILL_DONE;
        }
        setQuery(resolved?.query ?? "");
        setOpen(true);
        return PILL_DONE;
    });
    useMenuDismiss(open, root, close);
    // One cap on every page: 70% of the window, never below the minimum.
    const maxRoom = typeof window === "undefined" || !Number.isFinite(window.innerHeight)
        ? undefined
        : Math.max(320, Math.round(window.innerHeight * 0.7));
    const placed = usePopoverPlacement(open, root, undefined, maxRoom, true);

    const { settings, choice } = controls;
    const name = settings === undefined || choice === undefined ? "Model" : shortModelName(settings, choice);
    const fullName = settings === undefined || choice === undefined ? name : modelName(settings, choice);
    const provider = settings === undefined || choice?.provider === undefined ? undefined : providerLabel(settings, choice.provider);
    const connection = useMemo(
        () => settings === undefined || choice === undefined ? undefined : sharedNameProvider(settings, choice),
        [settings, choice],
    );
    const title = provider === undefined ? "Choose a model" : `${fullName}, via ${provider}`;

    return (
        <div className="model-picker" ref={root}>
            <button
                type="button"
                className="pill-button model-pill"
                aria-haspopup="menu"
                aria-expanded={open}
                title={title}
                disabled={!controls.enabled}
                onClick={() => {
                    if (open) close();
                    else {
                        setQuery("");
                        setOpen(true);
                    }
                }}
            >
                <span className="pill-label">{name}</span>
                {connection === undefined ? null : <span className="pill-sub model-connection">{connection}</span>}
                {controls.note === undefined ? null : <span className="pill-sub">{controls.note}</span>}
                <ChevronDownIcon className="pill-chevron" />
            </button>
            {open && settings !== undefined ? (
                <ModelMenu controls={controls} settings={settings} loadRecent={loadRecent} onClose={close} onBrowse={onBrowse} style={placed} initialQuery={query} />
            ) : null}
        </div>
    );
}

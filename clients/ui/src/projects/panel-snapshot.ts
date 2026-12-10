import { useEffect, useRef } from "react";

import {
    PROJECT_PANEL_PROTOCOL_VERSION,
    type ProjectPanelContext,
    type ProjectPanelId,
    type ProjectPanelProject,
    type ProjectPanelSnapshot,
    type ProjectPanelTheme,
    type ProjectPanelThreadGroup,
} from "./panel-protocol.ts";

export interface ProjectPanelModel {
    readonly project: ProjectPanelProject;
    readonly panel: ProjectPanelId;
    readonly threads: readonly ProjectPanelThreadGroup[];
    readonly context: ProjectPanelContext;
}

export function buildProjectPanelSnapshot(model: ProjectPanelModel, theme: ProjectPanelTheme): ProjectPanelSnapshot {
    return {
        version: PROJECT_PANEL_PROTOCOL_VERSION,
        project: model.project,
        panel: model.panel,
        theme,
        threads: model.threads,
        context: model.context,
    };
}

// The attributes the theme and appearance stores set on the main window's root; the panel copies
// them so its styles resolve the same values.
const THEME_ATTRIBUTES = ["data-theme", "data-color-scheme", "data-density", "data-reduce-motion"] as const;

// Reads the values the main window resolved onto its root. Inline custom properties are exactly the
// ones the theme store set, so an imported theme arrives without the panel loading any CSS itself.
export function readProjectPanelTheme(root: HTMLElement = document.documentElement): ProjectPanelTheme {
    const attributes: Record<string, string> = {};
    for (const name of THEME_ATTRIBUTES) {
        const value = root.getAttribute(name);
        if (value !== null) attributes[name] = value;
    }
    const scheme = getComputedStyle(root).getPropertyValue("color-scheme").trim();
    if (scheme !== "") attributes["color-scheme"] = scheme;
    const variables: Record<string, string> = {};
    for (let index = 0; index < root.style.length; index += 1) {
        const name = root.style.item(index);
        if (!name.startsWith("--")) continue;
        const value = root.style.getPropertyValue(name).trim();
        if (value !== "") variables[name] = value;
    }
    return { attributes, variables };
}

export interface ProjectPanelSender {
    push(snapshot: ProjectPanelSnapshot): void;
    dispose(): void;
}

// Coalesces snapshot pushes to one send per animation frame; the last push in a frame wins.
export function createProjectPanelSender(
    send: (snapshot: ProjectPanelSnapshot) => void,
    schedule: (callback: () => void) => number = scheduleFrame,
    cancel: (handle: number) => void = cancelFrame,
): ProjectPanelSender {
    let pending: ProjectPanelSnapshot | undefined;
    let handle: number | undefined;
    return {
        push(snapshot) {
            pending = snapshot;
            if (handle !== undefined) return;
            handle = schedule(() => {
                handle = undefined;
                const value = pending;
                pending = undefined;
                if (value !== undefined) send(value);
            });
        },
        dispose() {
            if (handle !== undefined) cancel(handle);
            handle = undefined;
            pending = undefined;
        },
    };
}

function scheduleFrame(callback: () => void): number {
    if (typeof requestAnimationFrame === "function") return requestAnimationFrame(callback);
    return setTimeout(callback, 16) as unknown as number;
}

function cancelFrame(handle: number): void {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
    else clearTimeout(handle);
}

// Sends the containers' current state down to the panel view. The model is built by the caller from
// the same hooks the in-window containers use, so nothing is computed twice.
export function useProjectPanelSnapshot(model: ProjectPanelModel): void {
    const sender = useRef<ProjectPanelSender | undefined>(undefined);
    const latest = useRef(model);
    latest.current = model;
    if (sender.current === undefined) {
        sender.current = createProjectPanelSender((snapshot) => {
            const bridge = window.veraDesktop;
            if (typeof bridge?.projectPanel !== "function") return;
            void bridge.projectPanel("snapshot", snapshot);
        });
    }
    useEffect(() => () => {
        sender.current?.dispose();
    }, []);
    useEffect(() => {
        sender.current?.push(buildProjectPanelSnapshot(model, readProjectPanelTheme()));
    }, [model]);
    // A theme or appearance change rewrites the root's attributes and inline properties while the
    // model stays the same, so the theme is re-read and pushed on its own.
    useEffect(() => {
        if (typeof MutationObserver !== "function") return undefined;
        const root = document.documentElement;
        const observer = new MutationObserver(() => {
            sender.current?.push(buildProjectPanelSnapshot(latest.current, readProjectPanelTheme()));
        });
        observer.observe(root, {
            attributes: true,
            attributeFilter: ["style", "data-theme", "data-color-scheme", "data-density", "data-reduce-motion"],
        });
        return () => observer.disconnect();
    }, []);
}

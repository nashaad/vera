import { useEffect, useSyncExternalStore } from "react";

import { NO_PINS, parsePins, togglePin, toggleProjectPin as toggleProjectPinInSaved, type SavedPins } from "../protocol/pins.ts";

interface EarlyToggle {
    readonly list: "sessions" | "projects";
    readonly id: string;
}

let pins: SavedPins = NO_PINS;
let loading: Promise<void> | undefined;
// Toggles made before the file is read are replayed over what it holds.
let early: EarlyToggle[] = [];
let loaded = false;
// The row whose Pin the sidebar moves focus to once the change renders.
let focusAfter: string | undefined;
let focusAfterProject: string | undefined;
const listeners = new Set<() => void>();

function publish(next: SavedPins): void {
    pins = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function load(): void {
    if (loading !== undefined) return;
    const bridge = window.veraDesktop;
    if (bridge === undefined) {
        loaded = true;
        loading = Promise.resolve();
        return;
    }
    loading = bridge.loadPins()
        .then((saved) => parsePins(saved) ?? NO_PINS, () => NO_PINS)
        .then((saved) => {
            loaded = true;
            const replayed = early.reduce(
                (current, toggle) => toggle.list === "projects"
                    ? toggleProjectPinInSaved(current, toggle.id)
                    : togglePin(current, toggle.id),
                saved,
            );
            if (early.length > 0) bridge.savePins(replayed);
            early = [];
            publish(replayed);
        });
}

// Test support: forget what the file held so the next mount reads it again.
export function resetPins(): void {
    pins = NO_PINS;
    loading = undefined;
    early = [];
    loaded = false;
    focusAfter = undefined;
    focusAfterProject = undefined;
}

export function isPinned(id: string): boolean {
    return pins.sessions.includes(id);
}

export function isProjectPinned(id: string): boolean {
    return pins.projects.includes(id);
}

export function toggleSessionPin(id: string): void {
    const next = togglePin(pins, id);
    focusAfter = id;
    if (!loaded) early.push({ list: "sessions", id });
    else window.veraDesktop?.savePins(next);
    publish(next);
}

export function toggleProjectPin(id: string): void {
    const next = toggleProjectPinInSaved(pins, id);
    focusAfterProject = id;
    if (!loaded) early.push({ list: "projects", id });
    else window.veraDesktop?.savePins(next);
    publish(next);
}

// Reads and clears the row a pin change moved, so the sidebar can put focus back on its Pin.
export function takePinFocus(): string | undefined {
    const id = focusAfter;
    focusAfter = undefined;
    return id;
}

export function takeProjectPinFocus(): string | undefined {
    const id = focusAfterProject;
    focusAfterProject = undefined;
    return id;
}

export function usePinnedSessions(): readonly string[] {
    useEffect(load, []);
    return useSyncExternalStore(subscribe, () => pins.sessions);
}

export function usePinnedProjects(): readonly string[] {
    useEffect(load, []);
    return useSyncExternalStore(subscribe, () => pins.projects);
}

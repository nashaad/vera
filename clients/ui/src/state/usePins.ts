import { useEffect, useSyncExternalStore } from "react";

import {
    NO_PINS, parsePins, togglePagePin as togglePagePinInSaved, togglePin,
    toggleProjectPin as toggleProjectPinInSaved, type SavedPins,
} from "../protocol/pins.ts";

interface EarlyToggle {
    readonly list: keyof SavedPins;
    readonly id: string;
}

const TOGGLES: Readonly<Record<keyof SavedPins, (pins: SavedPins, id: string) => SavedPins>> = {
    sessions: togglePin,
    projects: toggleProjectPinInSaved,
    pages: togglePagePinInSaved,
};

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
            const replayed = early.reduce((current, toggle) => TOGGLES[toggle.list](current, toggle.id), saved);
            if (early.length > 0) bridge.savePins(replayed);
            early = [];
            publish(replayed);
        });
}

// Reads the file again after a removal changed it, so a later save does not write the old pins back.
export function reloadPins(): void {
    if (!loaded) return;
    loaded = false;
    loading = undefined;
    load();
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

function toggleAndSave(list: keyof SavedPins, id: string): void {
    const next = TOGGLES[list](pins, id);
    if (!loaded) early.push({ list, id });
    else window.veraDesktop?.savePins(next);
    publish(next);
}

export function toggleSessionPin(id: string): void {
    focusAfter = id;
    toggleAndSave("sessions", id);
}

export function toggleProjectPin(id: string): void {
    focusAfterProject = id;
    toggleAndSave("projects", id);
}

export function togglePagePin(key: string): void {
    toggleAndSave("pages", key);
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

// Reads the pin file only once there is a page that can be pinned, so a window without one does not.
export function usePinnedPages(hasPinnablePages: boolean): readonly string[] {
    useEffect(() => {
        if (hasPinnablePages) load();
    }, [hasPinnablePages]);
    return useSyncExternalStore(subscribe, () => pins.pages);
}

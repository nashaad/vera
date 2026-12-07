import { useEffect, useSyncExternalStore } from "react";

import { showToast } from "../overlays/toasts.ts";
import { NO_SESSION_TAGS, parseSessionTags, setTagColor, setTagIcon, type SavedSessionTags, type SessionIcon, type SessionTagColor } from "../protocol/session-tags.ts";

interface ColorChange { readonly id: string; readonly field: "color"; readonly value: SessionTagColor | undefined }
interface IconChange { readonly id: string; readonly field: "icon"; readonly value: SessionIcon | undefined }
type Change = ColorChange | IconChange;
let tags: SavedSessionTags = NO_SESSION_TAGS;
let saved: SavedSessionTags = NO_SESSION_TAGS;
let started = false;
let running = false;
let loaded = false;
let generation = 0;
const pending: Change[] = [];
const listeners = new Set<() => void>();

function apply(state: SavedSessionTags, change: Change): SavedSessionTags {
    return change.field === "color" ? setTagColor(state, change.id, change.value) : setTagIcon(state, change.id, change.value);
}
function publish(): void {
    tags = pending.reduce(apply, saved);
    for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
export function resetSessionTags(): void {
    generation += 1;
    tags = NO_SESSION_TAGS;
    saved = NO_SESSION_TAGS;
    started = false;
    running = false;
    loaded = false;
    pending.length = 0;
    listeners.clear();
}
async function drain(): Promise<void> {
    if (running) return;
    running = true;
    const current = generation;
    const stale = () => current !== generation;
    const bridge = window.veraDesktop;
    try {
        if (bridge === undefined) {
            if (pending.length > 0) showToast("The change could not be saved", "danger");
            pending.length = 0;
            publish();
            return;
        }
        if (!loaded) {
            loaded = true;
            try {
                const next = parseSessionTags(await bridge.loadSessionTags());
                if (stale()) return;
                if (next === undefined) throw new Error("Invalid session tags");
                saved = next;
            } catch {
                if (stale()) return;
                showToast("Session tags could not be loaded", "danger");
            }
            if (stale()) return;
            publish();
        }
        while (pending.length > 0) {
            if (stale()) return;
            const change = pending[0]!;
            try {
                const next = parseSessionTags(await bridge.updateSessionTag(change.id, change.field, change.value));
                if (stale()) return;
                if (next === undefined) throw new Error("Invalid session tags");
                saved = next;
            } catch {
                if (stale()) return;
                showToast("The change could not be saved", "danger");
            }
            pending.shift();
            publish();
        }
    } finally {
        if (!stale()) running = false;
    }
}
function load(): void {
    if (started) return;
    started = true;
    void drain();
}
function change(action: Change): void {
    if (pending.length >= 500) {
        showToast("The change could not be saved", "danger");
        return;
    }
    pending.push(action);
    publish();
    if (!started) load();
    else void drain();
}
export function setSessionTagColor(id: string, color: SessionTagColor | undefined): void {
    change({ id, field: "color", value: color });
}
export function setSessionTagIcon(id: string, icon: SessionIcon | undefined): void {
    change({ id, field: "icon", value: icon });
}
export function useSessionTags(): SavedSessionTags {
    useEffect(load, []);
    return useSyncExternalStore(subscribe, () => tags, () => NO_SESSION_TAGS);
}

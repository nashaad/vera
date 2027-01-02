import { useSyncExternalStore } from "react";

import type { Overlay } from "../commands/overlay-ids.ts";
import type { CommandPickItem } from "../protocol/extension-commands.ts";
import { feedbackAvailable } from "./feedback-available.ts";
import { promptShown, replacementStopped } from "./sheetStack.ts";

export type { Overlay };

// A list an extension command asked the person to choose from. It is not an `Overlay`: it has no command of its own.
export interface PickerRequest {
    readonly title: string;
    readonly items: readonly CommandPickItem[];
    readonly cut: boolean;
    readonly choose: (key: string) => void;
}

let open: Overlay | undefined;
let picker: PickerRequest | undefined;
// The update sheet is not an `Overlay`: it has no command of its own and opens from the sidebar's chip.
let updateSheet = false;
// The config file editor is not an `Overlay`: it opens from the palette.
let configFile = false;
let screenshot: string | undefined;
let generation = 0;

export function feedbackScreenshot(): string | undefined { return screenshot; }
const listeners = new Set<() => void>();

function emit(): void {
    for (const listener of listeners) listener();
}

// A question on screen, or a sheet that has to ask one first, keeps the new sheet from opening.
function heldBack(): boolean {
    return promptShown() || replacementStopped();
}

function set(next: Overlay | undefined): void {
    if (next === open) return;
    open = next;
    if (next !== undefined) {
        picker = undefined;
        updateSheet = false;
        configFile = false;
    }
    emit();
}

// One thing is open at a time, so the picker replaces an open overlay and an overlay replaces the picker.
export function openPicker(request: PickerRequest): void {
    if (heldBack()) return;
    generation++;
    open = undefined;
    updateSheet = false;
    picker = request;
    emit();
}

export function closePicker(): void {
    if (picker === undefined) return;
    picker = undefined;
    emit();
}

export function openOverlay(overlay: Overlay): void {
    if (heldBack()) return;
    if (overlay === "feedback" && !feedbackAvailable()) return;
    const current = ++generation;
    if (overlay !== "feedback") { set(overlay); return; }
    set(undefined);
    screenshot = undefined;
    requestAnimationFrame(() => requestAnimationFrame(() => {
        void (window.veraDesktop?.captureFeedback?.() ?? Promise.resolve(undefined)).catch(() => undefined).then((image) => {
            if (generation !== current) return;
            screenshot = image;
            set("feedback");
        });
    }));
}

export function openUpdateSheet(): void {
    if (heldBack()) return;
    generation++;
    open = undefined;
    picker = undefined;
    updateSheet = true;
    emit();
}

export function closeUpdateSheet(): void {
    if (!updateSheet) return;
    updateSheet = false;
    emit();
}

export function openConfigFile(): void {
    if (heldBack()) return;
    generation++;
    open = undefined;
    picker = undefined;
    updateSheet = false;
    configFile = true;
    emit();
}

export function closeConfigFile(): void {
    if (!configFile) return;
    configFile = false;
    emit();
}

export function configFileOpen(): boolean {
    return configFile;
}

export function closeOverlay(): void {
    generation++;
    closePicker();
    closeUpdateSheet();
    closeConfigFile();
    set(undefined);
}

// Makes way for an item opened from outside the window. A sheet that can hold unsaved text stays over it.
export function closeOverlayForItem(): void {
    if (configFile || open === "feedback" || promptShown()) return;
    closeOverlay();
}

export function openedOverlay(): Overlay | undefined {
    return open;
}

export function openedPicker(): PickerRequest | undefined {
    return picker;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useOverlay(): Overlay | undefined {
    return useSyncExternalStore(subscribe, () => open);
}

export function useUpdateSheet(): boolean {
    return useSyncExternalStore(subscribe, () => updateSheet);
}

export function usePicker(): PickerRequest | undefined {
    return useSyncExternalStore(subscribe, () => picker);
}

export function useConfigFile(): boolean {
    return useSyncExternalStore(subscribe, () => configFile);
}

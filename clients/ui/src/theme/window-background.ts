import type { DesktopBridge } from "../protocol/bridge.ts";
import type { ThemeRoot } from "./apply.ts";

export type WindowBackgroundBridge = Pick<DesktopBridge, "setWindowBackground" | "setTheme" | "windowTranslucencySupported">;

function pageSurface(): string {
    return getComputedStyle(document.documentElement).getPropertyValue("--vera-surface");
}

export function isWindowTranslucent(
    requested: boolean,
    bridge: WindowBackgroundBridge | undefined = globalThis.window?.veraDesktop,
): boolean {
    return requested && bridge?.windowTranslucencySupported === true;
}

export function syncWindowBackground(
    requested: boolean,
    root: ThemeRoot,
    bridge: WindowBackgroundBridge | undefined = globalThis.window?.veraDesktop,
    surface = pageSurface,
): void {
    const translucent = isWindowTranslucent(requested, bridge);
    root.setAttribute("data-window-translucent", String(translucent));
    if (bridge === undefined) return;
    const color = surface().trim();
    if (color.length > 0) bridge.setWindowBackground(color, translucent);
}

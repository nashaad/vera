import { applyTheme, resolveThemeChoice, type ThemeRoot } from "./apply.ts";
import { applyAppearance, readAppearance, type Appearance } from "./preferences.ts";
import { storeTheme } from "./storage.ts";
import type { ThemeChoice } from "./tokens.ts";
import { syncWindowBackground, type WindowBackgroundBridge } from "./window-background.ts";

export interface ThemeEnvironment {
    readonly root?: ThemeRoot;
    readonly bridge?: WindowBackgroundBridge;
    readonly surface?: () => string;
    readonly appearance?: Appearance;
}

// Applies a theme, then reports the resolved surface color so the native window
// behind the page matches it; the page paints a frame late during a resize.
// The theme name goes with it so the View menu can check the current theme.
export function activateTheme(choice: ThemeChoice, environment: ThemeEnvironment = {}): void {
    const root = environment.root ?? document.documentElement;
    const name = applyTheme(choice, root);
    const appearance = environment.appearance ?? readAppearance();
    applyAppearance(appearance, name, root);
    const bridge = environment.bridge ?? globalThis.window?.veraDesktop;
    bridge?.setTheme(name);
    syncWindowBackground(appearance.translucentWindow, root, bridge, environment.surface);
}

// A theme the person picked: applied now and remembered for the next launch.
export function switchTheme(choice: ThemeChoice): void {
    activateTheme(choice);
    storeTheme(resolveThemeChoice(choice));
}

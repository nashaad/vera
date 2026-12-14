import { expect, test } from "bun:test";
import type { TerminalColors } from "@opentui/core";

import themeCatalog from "../../config/tui-themes.json" with { type: "json" };
import type { TuiThemeName } from "../../clients/tui/theme.ts";
import { resolveTuiTheme } from "../../clients/tui/theme-catalog.ts";
import {
    BUILT_IN_TUI_THEMES,
    TUI_THEME_REQUIRED_ROLES,
    VERA_TUI_THEME,
    resolveSystemTuiTheme,
    themeFromTerminal,
    tuiRecessColor,
    tuiStripeColor,
} from "../../clients/tui/theme.ts";

function terminalColors(): TerminalColors {
    return {
        palette: [
            "#101010", "#aa0000", "#00aa00", "#aa5500",
            "#0000aa", "#aa00aa", "#00aaaa", "#aaaaaa",
        ],
        defaultBackground: "#111111",
        defaultForeground: "#eeeeee",
        cursorColor: null,
        mouseForeground: null,
        mouseBackground: null,
        tekForeground: null,
        tekBackground: null,
        highlightBackground: null,
        highlightForeground: null,
    };
}

test("TUI system theme uses terminal foreground and ANSI colors", () => {
    const theme = themeFromTerminal(terminalColors());

    expect(theme.text).toBe("#eeeeee");
    expect(theme.muted).toBe("#7c7c7c");
    expect(theme.background).toBe("#111111");
    expect(theme.accent).toBe("#00aaaa");
    expect(theme.notice).toBe("#aa5500");
    expect(theme.danger).toBe("#aa0000");
    expect(theme.success).toBe("#00aa00");
    expect(theme.critical).toBe("#ff3b30");
    expect(theme.secondary).toBe("#c586c0");
    expect(theme.focus).toBe("#22c55e");
    expect(theme.inactive).toBe("#4b5563");
    expect(theme.activityTrail).toBe("#B8B6D9");
    expect(theme.dangerSurface).toBe("#210b0b");
    expect(theme.diffAdded).toBe("#00aa00");
    expect(theme.diffRemoved).toBe("#aa0000");
    expect(theme.code).toBe("#00aaaa");
    expect(theme.panel).not.toBe(VERA_TUI_THEME.panel);
});

test("TUI uses Vera colors by default", async () => {
    const theme = await resolveTuiTheme({
        async getPalette() {
            return terminalColors();
        },
    });

    expect(theme).toBe(VERA_TUI_THEME);
    expect(theme.success).toBe("#9ECE6A");
    expect(theme.code).toBe("#B8B6D9");
});

test("recessed surfaces sit behind the transcript ground", () => {
    expect(tuiRecessColor(VERA_TUI_THEME)).toBe("#08090c");
    expect(tuiRecessColor({
        ...VERA_TUI_THEME,
        background: "#000000",
    })).toBe("#000000");
});

test("TUI system theme falls back to Vera colors when detection fails", async () => {
    const theme = await resolveSystemTuiTheme({
        async getPalette() {
            throw new Error("palette unavailable");
        },
    });

    expect(theme).toBe(VERA_TUI_THEME);
});

test("named themes resolve their configured dark palettes", async () => {
    const renderer = { async getPalette() { return terminalColors(); } };

    expect(await resolveTuiTheme(renderer, "orng")).toMatchObject({
        accent: "#EC5B2B",
        background: "#111111",
        panel: "#181818",
        element: "#222222",
    });
    expect((await resolveTuiTheme(renderer, "palenight")).background).toBe("#292d3e");
    expect((await resolveTuiTheme(renderer, "synthwave")).success).toBe("#72f1b8");
    expect((await resolveTuiTheme(renderer, "nightowl")).panel).toBe("#0b253a");
    expect((await resolveTuiTheme(renderer, "github")).text).toBe("#c9d1d9");
    expect((await resolveTuiTheme(renderer, "system")).background).toBe("#111111");
});

test("retro themes carry their own structural chrome", async () => {
    const renderer = { getPalette: async () => terminalColors() };
    expect(await resolveTuiTheme(renderer, "norton-commander")).toMatchObject({
        background: "#121B70",
        panel: "#1E28A0",
        input: "#0C1458",
        menu: "#1E28A0",
        chrome: "norton",
        selectionText: "#000000",
    });
    expect(await resolveTuiTheme(renderer, "windows-31")).toMatchObject({
        background: "#FFFFFF",
        panel: "#C0C0C0",
        input: "#FFFFFF",
        chrome: "plain",
        selectionText: "#FFFFFF",
        hud: {
            background: "#000080",
            border: "#00AAAA",
            text: "#FFFFFF",
            muted: "#80C8C8",
            accent: "#00FFFF",
            notice: "#FFFF55",
            success: "#55FF55",
        },
    });
});

test("midnight blue maps its editor and syntax palette to TUI roles", async () => {
    const renderer = { async getPalette() { return terminalColors(); } };

    expect(await resolveTuiTheme(renderer, "midnight-blue")).toEqual({
        accent: "#82AAFF",
        text: "#c7d5d6",
        muted: "#546E7A",
        notice: "#F9D768",
        danger: "#FF5370",
        success: "#C3E88D",
        critical: "#ff3b30",
        secondary: "#c586c0",
        focus: "#22c55e",
        inactive: "#4b5563",
        activityTrail: "#B8B6D9",
        dangerSurface: "#210b0b",
        diffAdded: "#79A85B",
        diffRemoved: "#B94A5E",
        code: "#9b92ea",
        background: "#14171C",
        panel: "#252933",
        element: "#2C4069",
        input: "#14171C",
        menu: "#252933",
        chrome: "plain",
        selectionText: "#14171C",
    });
});

test("Midnight Blue II remixes the source palette around its gold accent", async () => {
    const renderer = { async getPalette() { return terminalColors(); } };

    expect(await resolveTuiTheme(renderer, "midnight-blue-ii")).toEqual({
        accent: "#F9D768",
        text: "#B2CCD6",
        muted: "#65737E",
        notice: "#F37D3B",
        danger: "#FF5370",
        success: "#C3E88D",
        critical: "#ff3b30",
        secondary: "#c586c0",
        focus: "#22c55e",
        inactive: "#4b5563",
        activityTrail: "#B8B6D9",
        dangerSurface: "#210b0b",
        diffAdded: "#79A85B",
        diffRemoved: "#B94A5E",
        code: "#82AAFF",
        background: "#14171C",
        panel: "#283246",
        element: "#222F47",
        input: "#14171C",
        menu: "#283246",
        chrome: "plain",
        selectionText: "#14171C",
    });
});

test("muted blue uses Codex transcript, inline code, and detail colors", async () => {
    const renderer = { async getPalette() { return terminalColors(); } };
    const theme = await resolveTuiTheme(renderer, "muted-blue");

    expect(theme).toEqual({
        accent: "#4C9BCF",
        text: "#02A2FF",
        muted: "#175B8B",
        notice: "#FEFC59",
        danger: "#FF6B6B",
        success: "#A7E3A1",
        critical: "#ff3b30",
        secondary: "#c586c0",
        focus: "#22c55e",
        inactive: "#4b5563",
        activityTrail: "#B8B6D9",
        dangerSurface: "#210b0b",
        diffAdded: "#4F9A62",
        diffRemoved: "#B95151",
        code: "#74C0FF",
        background: "#0F1117",
        panel: "#171B23",
        element: "#2C2D31",
        input: "#0F1117",
        menu: "#171B23",
        chrome: "plain",
        selectionText: "#0F1117",
    });
});

test("theme can define dedicated HUD overrides", async () => {
    const renderer = { async getPalette() { return terminalColors(); } };
    const theme = await resolveTuiTheme(renderer, "windows-31");
    expect(theme.hud).toEqual({
        background: "#000080",
        border: "#00AAAA",
        text: "#FFFFFF",
        muted: "#80C8C8",
        accent: "#00FFFF",
        notice: "#FFFF55",
        success: "#55FF55",
    });
});

test("no theme paints a notice in a color it also uses to alarm", async () => {
    const renderer = { async getPalette() { return terminalColors(); } };
    for (const name of Object.keys(themeCatalog.themes)) {
        const theme = await resolveTuiTheme(renderer, name as TuiThemeName);
        // A notice that shares the danger or accent color reads as an error
        // or as a heading, and a confirmation is neither.
        expect([name, theme.notice === theme.danger]).toEqual([name, false]);
        expect([name, theme.notice === theme.accent]).toEqual([name, false]);
    }
});

test("every configured theme declares the complete Vera role set", () => {
    for (const [name, theme] of Object.entries(themeCatalog.themes)) {
        for (const role of TUI_THEME_REQUIRED_ROLES) {
            expect([name, role, role in theme]).toEqual([name, role, true]);
        }
    }
});

test("each new built-in theme resolves to its own configured palette", async () => {
    const renderer = { async getPalette() { return terminalColors(); } };
    const configured: Record<string, { background: string; accent: string }> = themeCatalog.themes;
    for (const name of ["github-light", "gruvbox-dark-hard", "gruvbox-light-hard", "gruvbox-drakenlords-dark-draken"]) {
        expect(Object.keys(configured)).toContain(name);
        const theme = await resolveTuiTheme(renderer, name as TuiThemeName);
        expect([name, theme.background, theme.accent])
            .toEqual([name, configured[name]!.background, configured[name]!.accent]);
    }
});

test("every built-in theme stripes rows apart from both the panel and the cursor", () => {
    for (const entry of BUILT_IN_TUI_THEMES) {
        const stripe = tuiStripeColor(entry.theme).toLowerCase();
        expect(stripe, entry.name).not.toBe(entry.theme.panel.toLowerCase());
        expect(stripe, entry.name).not.toBe(entry.theme.accent.toLowerCase());
    }
});

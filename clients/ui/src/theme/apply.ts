import { BUILTIN_COLOR_SCHEME, BUILTIN_THEMES } from "./builtin.ts";
import { importedFileById, importedSchemeById } from "./imported-registry.ts";
import libraryTilePalette from "./library-tile-palette.json";
import sessionTagPalette from "./session-tag-palette.json";
import {
    COLOR_TOKENS,
    DEFAULT_THEME,
    isThemeName,
    VALUE_TOKENS,
    type ThemeChoice,
    type ThemeFile,
    type ThemeName,
} from "./tokens.ts";

export interface ThemeRoot {
    setAttribute(name: string, value: string): void;
    readonly style: { setProperty(name: string, value: string): void };
}

// An imported theme that is not loaded, such as one whose file was removed, resolves to the default.
export function resolveThemeChoice(choice: ThemeChoice): ThemeChoice {
    return isThemeName(choice) || importedFileById(choice) !== undefined ? choice : DEFAULT_THEME;
}

export function themeFile(choice: ThemeChoice): ThemeFile {
    if (isThemeName(choice)) return BUILTIN_THEMES[choice];
    return importedFileById(choice) ?? BUILTIN_THEMES[DEFAULT_THEME];
}

function colorScheme(choice: ThemeChoice): "dark" | "light" {
    if (isThemeName(choice)) return BUILTIN_COLOR_SCHEME[choice];
    return importedSchemeById(choice) ?? BUILTIN_COLOR_SCHEME[DEFAULT_THEME];
}

const TILE_FILL = "library-tile";
const TILE_INK = "library-tile-ink";

// Returns the choice that was applied, which is the default when the one asked for is not loaded.
export function applyTheme(
    choice: ThemeChoice,
    root: ThemeRoot = document.documentElement,
): ThemeChoice {
    const applied = resolveThemeChoice(choice);
    const theme = themeFile(applied);
    for (const token of COLOR_TOKENS) {
        const value = theme.palette[theme.colors[token]];
        if (value !== undefined) root.style.setProperty(`--vera-${token}`, value);
    }
    for (const token of VALUE_TOKENS) {
        root.style.setProperty(`--vera-${token}`, theme.values[token]);
    }
    const scheme = colorScheme(applied);
    for (const [color, tones] of Object.entries(sessionTagPalette[scheme])) {
        root.style.setProperty(`--session-glyph-${color}-primary`, tones[0]!);
        root.style.setProperty(`--session-glyph-${color}-secondary`, tones[1]!);
        root.style.setProperty(`--session-glyph-${color}-highlight`, tones[2]!);
    }
    for (const [color, value] of Object.entries(sessionTagPalette.dots[scheme])) {
        root.style.setProperty(`--session-tag-${color}`, value);
    }
    // Themes do not carry the Library tile colors; each color scheme has one palette.
    libraryTilePalette[scheme].fill.forEach((color, slot) => root.style.setProperty(`--vera-${TILE_FILL}-${slot}`, color));
    libraryTilePalette[scheme].ink.forEach((color, slot) => root.style.setProperty(`--vera-${TILE_INK}-${slot}`, color));
    root.setAttribute("data-theme", applied);
    root.setAttribute("data-color-scheme", colorScheme(applied));
    root.style.setProperty("color-scheme", scheme);
    return applied;
}

export function startingThemeName(): ThemeName {
    return DEFAULT_THEME;
}

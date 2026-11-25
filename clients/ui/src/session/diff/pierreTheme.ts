import { registerCustomTheme } from "@pierre/diffs";

import { BUILTIN_THEMES } from "../../theme/builtin.ts";
import type { ColorToken } from "../../theme/tokens.ts";

export const VERA_DIFF_THEME = "vera-diff";

type ThemeType = "light" | "dark";

interface TokenRule {
    readonly scope: readonly string[];
    readonly token: `--vera-${ColorToken}`;
}

const tokenRules: readonly TokenRule[] = [
    { scope: ["comment", "punctuation.definition.comment"], token: "--vera-syntax-comment" },
    { scope: ["string", "string.template", "string.regexp", "punctuation.definition.string"], token: "--vera-syntax-string" },
    { scope: ["constant.numeric", "constant.language", "constant.character"], token: "--vera-syntax-number" },
    { scope: ["keyword", "keyword.control", "keyword.operator", "storage", "storage.modifier"], token: "--vera-syntax-keyword" },
    { scope: ["entity.name.function", "support.function", "meta.function-call"], token: "--vera-syntax-function" },
    { scope: ["entity.name.type", "entity.name.class", "support.type", "support.class", "storage.type"], token: "--vera-syntax-type" },
    { scope: ["variable.other.property", "variable.other.member", "meta.object-literal.key", "support.variable.property"], token: "--vera-syntax-property" },
    { scope: ["entity.name.tag", "punctuation.definition.tag", "meta.tag"], token: "--vera-syntax-tag" },
    { scope: ["punctuation", "meta.brace"], token: "--vera-text-muted" },
];

const theme = {
    name: VERA_DIFF_THEME,
    type: "dark" as const,
    colors: {
        "editor.foreground": "var(--vera-text)",
        "editor.background": "var(--vera-surface-code)",
    },
    tokenColors: tokenRules.map((rule) => ({ scope: [...rule.scope], settings: { foreground: `var(${rule.token})` } })),
};

registerCustomTheme(VERA_DIFF_THEME, () => Promise.resolve(theme));

export function activeThemeType(): ThemeType {
    if (typeof document === "undefined") return "dark";
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    return scheme.split(/\s+/).includes("light") ? "light" : "dark";
}

const HEX_COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
const EDIT_THEME_PREFIX = "vera-diff-edit";
// Registrations are permanent, so cap distinct palettes. Past the cap, the
// built-in palette for the active scheme keeps the editor readable.
const MAX_EDIT_THEMES = 24;
const FALLBACK_NAMES: Readonly<Record<ThemeType, string>> = {
    light: "vera-diff-edit-fallback-light",
    dark: "vera-diff-edit-fallback-dark",
};
const editThemes = new Map<string, EditTheme>();
const fallbackThemes = new Map<ThemeType, EditTheme>();
let editThemeCount = 0;

export interface EditTheme {
    readonly name: string;
    readonly type: ThemeType;
}

interface ConcreteColors {
    readonly foreground: string;
    readonly background: string;
    readonly tokens: readonly string[];
}

function resolvedToken(token: string, fallback: string): string {
    if (typeof document === "undefined") return fallback;
    const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    return HEX_COLOR.test(value) ? value : fallback;
}

function createEditTheme(name: string, type: ThemeType, colors: ConcreteColors) {
    return {
        name,
        type,
        colors: {
            "editor.foreground": colors.foreground,
            "editor.background": colors.background,
            "editorCursor.foreground": colors.foreground,
        },
        tokenColors: tokenRules.map((rule, index) => ({
            scope: [...rule.scope],
            settings: { foreground: colors.tokens[index] ?? colors.foreground },
        })),
    };
}

function registerEditTheme(name: string, type: ThemeType, colors: ConcreteColors): EditTheme {
    registerCustomTheme(name, () => Promise.resolve(createEditTheme(name, type, colors)));
    return { name, type };
}

function builtinColors(type: ThemeType): ConcreteColors {
    const file = BUILTIN_THEMES[type];
    const value = (token: TokenRule["token"]): string => {
        const color = token.slice("--vera-".length) as ColorToken;
        return file.palette[file.colors[color]]!;
    };
    return {
        foreground: value("--vera-text"),
        background: value("--vera-surface-code"),
        tokens: tokenRules.map((rule) => value(rule.token)),
    };
}

function fallbackEditTheme(type: ThemeType): EditTheme {
    const cached = fallbackThemes.get(type);
    if (cached !== undefined) return cached;
    const theme = registerEditTheme(FALLBACK_NAMES[type], type, builtinColors(type));
    fallbackThemes.set(type, theme);
    return theme;
}

// Shiki replaces every token color that is not a hex literal with a generated
// placeholder and expects the renderer to map it back. The static renderer does;
// Pierre's incremental editor tokenizer reads the raw color map, so edit mode
// needs concrete colors. Resolve them from the active Vera tokens on mount and
// reuse the registered theme whenever the same palette returns.
export function currentEditTheme(): EditTheme {
    const type = activeThemeType();
    const fallback = builtinColors(type);
    const foreground = resolvedToken("--vera-text", fallback.foreground);
    const background = resolvedToken("--vera-surface-code", fallback.background);
    const tokens = tokenRules.map((rule, index) => resolvedToken(rule.token, fallback.tokens[index] ?? fallback.foreground));
    const key = JSON.stringify([type, foreground, background, tokens]);
    const cached = editThemes.get(key);
    if (cached !== undefined) return cached;
    if (editThemes.size >= MAX_EDIT_THEMES) return fallbackEditTheme(type);
    editThemeCount += 1;
    const theme = registerEditTheme(`${EDIT_THEME_PREFIX}-${editThemeCount}`, type, { foreground, background, tokens });
    editThemes.set(key, theme);
    return theme;
}

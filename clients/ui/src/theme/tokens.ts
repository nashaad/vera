import { THEME_NAMES, type ThemeName } from "./registry.ts";
export { THEME_NAMES, type ThemeName } from "./registry.ts";

import { COLOR_TOKENS, VALUE_TOKENS } from "../../../shared/theme-tokens.ts";
export { COLOR_TOKENS, VALUE_TOKENS } from "../../../shared/theme-tokens.ts";

export const SYNTAX_TOKENS = [
    "syntax-comment",
    "syntax-keyword",
    "syntax-string",
    "syntax-number",
    "syntax-function",
    "syntax-type",
    "syntax-property",
    "syntax-tag",
] as const satisfies readonly (typeof COLOR_TOKENS)[number][];

export type SyntaxToken = (typeof SYNTAX_TOKENS)[number];
export type ColorToken = (typeof COLOR_TOKENS)[number];
export type ValueToken = (typeof VALUE_TOKENS)[number];
export type TokenName = ColorToken | ValueToken;

export const ALL_TOKENS: readonly TokenName[] = [...COLOR_TOKENS, ...VALUE_TOKENS];

export const DEFAULT_THEME: ThemeName = "dark";

export const IMPORTED_THEME_PREFIX = "imported:";
export type ImportedThemeId = `imported:${string}`;
// A theme the person can choose: one of the built-in names or an imported theme's id.
export type ThemeChoice = ThemeName | ImportedThemeId;

const THEME_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
// What names a theme to the page: a theme's slug, or an extension id and a slug joined by a dot.
const THEME_KEY = /^[a-z0-9][a-z0-9.-]{0,159}$/;

export interface ThemeFile {
    readonly name: string;
    readonly palette: Record<string, string>;
    readonly colors: Record<ColorToken, string>;
    readonly values: Record<ValueToken, string>;
}

export function isThemeName(value: string): value is ThemeName {
    return (THEME_NAMES as readonly string[]).includes(value);
}

export function isThemeSlug(value: string): boolean {
    return THEME_SLUG.test(value);
}

export function isThemeKey(value: string): boolean {
    return THEME_KEY.test(value);
}

export function importedThemeId(slug: string): ImportedThemeId {
    return `${IMPORTED_THEME_PREFIX}${slug}`;
}

// The key of a well-formed imported id. It is a theme's own slug for a theme saved in the old themes folder
// and for one imported from VS Code; any other extension's theme is keyed `<extension id>.<slug>`.
export function importedThemeSlug(value: string): string | undefined {
    if (!value.startsWith(IMPORTED_THEME_PREFIX)) return undefined;
    const key = value.slice(IMPORTED_THEME_PREFIX.length);
    return isThemeKey(key) ? key : undefined;
}

export function isImportedThemeId(value: string): value is ImportedThemeId {
    return importedThemeSlug(value) !== undefined;
}

export function isThemeChoice(value: string): value is ThemeChoice {
    return isThemeName(value) || isImportedThemeId(value);
}

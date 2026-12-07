const THEME_TOKENS: Readonly<Record<string, string>> = {
    "bg": "surface",
    "surface": "surface-raised",
    "surface-raised": "surface-panel",
    "surface-menu": "surface-menu",
    "border": "border",
    "border-strong": "border-input",
    "text": "text",
    "muted": "text-muted",
    "dim": "text-dim",
    "accent": "accent",
    "accent-text": "accent-text",
    "success": "success",
    "warning": "warning",
    "danger": "danger",
};

export interface DiscoverThemeVars {
    readonly [key: string]: string;
}

export function discoverThemeVars(read: (variable: string) => string, scheme: "dark" | "light"): DiscoverThemeVars {
    const vars: Record<string, string> = {};
    for (const [key, token] of Object.entries(THEME_TOKENS)) {
        const value = read(`--vera-${token}`).trim();
        if (value !== "") vars[key] = value;
    }
    vars.scheme = scheme;
    return vars;
}

// The page receives its colors through the frame URL, so the hash changes only when a token does.
export function discoverThemeKey(root: HTMLElement | undefined): string {
    if (root === undefined) return "";
    const style = getComputedStyle(root);
    const scheme = root.getAttribute("data-color-scheme") === "light" ? "light" : "dark";
    return JSON.stringify(discoverThemeVars((variable) => style.getPropertyValue(variable), scheme));
}

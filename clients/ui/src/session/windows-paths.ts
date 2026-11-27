export function uiPlatform(): string {
    return globalThis.window?.veraDesktop?.platform ?? (typeof process === "undefined" ? "" : process.platform);
}

export function windowsAbsolutePath(path: string, platform: string = uiPlatform()): boolean {
    return platform === "win32" && (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\"));
}

export function windowsPathName(path: string, platform: string = uiPlatform()): string | undefined {
    if (platform !== "win32") return undefined;
    return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function windowsPathUnder(root: string, path: string): string {
    const base = root.replaceAll("\\", "/").replace(/\/+$/, "");
    const normalized = path.replaceAll("\\", "/");
    const prefix = `${base.toLowerCase()}/`;
    return normalized.toLowerCase().startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : path;
}

export function windowsPastedPaths(text: string): readonly string[] {
    const line = text.trim();
    if (!line || /[\r\n]/.test(line)) return [];
    const paths: string[] = [];
    let current = "";
    let quote = "";
    for (const character of line) {
        if (quote) {
            if (character === quote) quote = "";
            else current += character;
        } else if (character === '"' || character === "'") quote = character;
        else if (character === " ") {
            if (current) paths.push(current);
            current = "";
        } else current += character;
    }
    if (quote) return [];
    if (current) paths.push(current);
    if (paths.length > 0 && paths.every((path) => windowsAbsolutePath(path, "win32"))) return paths;
    return windowsAbsolutePath(line, "win32") ? [line] : [];
}

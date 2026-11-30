export function escapeWikiTitle(title: string): string {
    return title.replace(/[\\#\]|]/g, "\\$&");
}

export function parseWikiTarget(target: string): { title: string; blockId: string | null } | null {
    const match = /^((?:\\[\\#\]|]|[^\\#\]|\r\n])+)(?:#\^([A-Za-z0-9-]+))?$/.exec(target);
    if (!match) return null;
    return { title: match[1]!.replace(/\\([\\#\]|])/g, "$1"), blockId: match[2] ?? null };
}

export function wikiImageTarget(target: string): { path: string; alt: string } | null {
    if (parseWikiTarget(target)?.blockId) return null;
    const [rawPath, alias] = target.split("|", 2);
    const path = rawPath?.trim();
    if (!path || !/\.(?:png|jpe?g|gif|webp|svg)(?:[?#].*)?$/i.test(path)) return null;
    return { path, alt: alias?.trim() || path };
}

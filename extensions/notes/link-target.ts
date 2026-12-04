import { parseWikiTarget } from "@corvines/markdown-editor/wiki";

export { escapeWikiTitle, parseWikiTarget } from "@corvines/markdown-editor/wiki";

export function wikiImageTarget(target: string): { path: string; alt: string } | null {
    if (parseWikiTarget(target)?.blockId) return null;
    const [rawPath, alias] = target.split("|", 2);
    const path = rawPath?.trim();
    if (!path || !/\.(?:png|jpe?g|gif|webp|svg)(?:[?#].*)?$/i.test(path)) return null;
    return { path, alt: alias?.trim() || path };
}

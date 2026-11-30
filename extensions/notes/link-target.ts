import { parseWikiTarget } from "../../packages/notes/src/wiki-target.ts";

export { escapeWikiTitle, parseWikiTarget } from "../../packages/notes/src/wiki-target.ts";

export function wikiImageTarget(target: string): { path: string; alt: string } | null {
    if (parseWikiTarget(target)?.blockId) return null;
    const [rawPath, alias] = target.split("|", 2);
    const path = rawPath?.trim();
    if (!path || !/\.(?:png|jpe?g|gif|webp|svg)(?:[?#].*)?$/i.test(path)) return null;
    return { path, alt: alias?.trim() || path };
}

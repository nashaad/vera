export const SEARCH_MAX_CHARACTERS = 1000;
export const SEARCH_MAX_WORDS = 16;
export const SEARCH_LIMIT_MESSAGE = `Search is limited to 1,000 characters and ${SEARCH_MAX_WORDS} words.`;

export function searchWords(query: string): readonly string[] | undefined {
    if (query.length > SEARCH_MAX_CHARACTERS) {
        let characters = 0;
        for (const _character of query) {
            if (++characters > SEARCH_MAX_CHARACTERS) return undefined;
        }
    }
    const text = query.replaceAll("\0", " ").trim();
    if (text.length === 0) return [];
    const seen = new Set<string>();
    const words: string[] = [];
    for (const term of text.split(/\s+/u)) {
        const key = term.replace(/[A-Z]/g, character => character.toLowerCase());
        if (seen.has(key)) continue;
        seen.add(key);
        if (seen.size > SEARCH_MAX_WORDS) return undefined;
        words.push(term);
    }
    return words;
}

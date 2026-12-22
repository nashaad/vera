export const CHARACTERS_PER_TOKEN = 4;

/** Four ASCII characters to a token, and one token for each other code point. */
export function estimateTextTokens(text: string): number {
    let ascii = 0;
    let other = 0;
    for (let index = 0; index < text.length; index += 1) {
        if (text.charCodeAt(index) < 128) {
            ascii += 1;
            continue;
        }
        other += 1;
        // A surrogate pair is one code point.
        if (text.codePointAt(index)! > 0xffff) index += 1;
    }
    return Math.ceil(ascii / CHARACTERS_PER_TOKEN) + other;
}

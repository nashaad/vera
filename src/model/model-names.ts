// Names a model or provider from its identifier. Catalog labels always win; this only fills a gap.

import { MODEL_SPELLINGS } from "./model-spellings.ts";

function upperWords(token: string): string {
    return token.replace(/[a-z]+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1));
}

function tokenName(token: string): string {
    const lower = token.toLowerCase();
    const brand = MODEL_SPELLINGS.get(lower);
    if (brand !== undefined) return brand;
    const prefixed = /^([a-z]+)(\d.*)$/.exec(lower);
    const prefixBrand = prefixed === null ? undefined : MODEL_SPELLINGS.get(prefixed[1]!);
    if (prefixBrand !== undefined) return `${prefixBrand}${upperWords(prefixed![2]!)}`;
    return upperWords(token);
}

/** The brand casing for a provider or maker identifier, when models.dev spells it. */
export function brandName(value: string): string | undefined {
    return MODEL_SPELLINGS.get(value.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

// "minimax/minimax-m4" names the maker twice; the later mention carries the model.
function dropRepeatedMaker(names: readonly string[]): string[] {
    const kept: string[] = [];
    for (const name of names) {
        const last = kept[kept.length - 1];
        if (last !== undefined && name.toLowerCase().startsWith(last.toLowerCase())) {
            kept[kept.length - 1] = name;
            continue;
        }
        kept.push(name);
    }
    return kept;
}

// "claude-sonnet-4-1" reads 4.1. A date suffix such as "0905" is more than two digits and stays apart.
function joinVersionParts(names: readonly string[]): string[] {
    const joined: string[] = [];
    for (const name of names) {
        const last = joined[joined.length - 1];
        if (last !== undefined && /^\d{1,2}$/.test(name) && /\d$/.test(last)) {
            joined[joined.length - 1] = `${last}.${name}`;
            continue;
        }
        joined.push(name);
    }
    return joined;
}

/**
 * A readable name for a model id such as "mimo-v2.5-pro" or "qwen3.6-35b-a3b".
 * Known brands keep their own casing; everything else is capitalized word by word.
 */
export function modelNameFromId(id: string): string {
    return joinVersionParts(dropRepeatedMaker(
        id.split(/[-/_\s]+/).filter((token) => token.length > 0).map(tokenName),
    )).join(" ");
}

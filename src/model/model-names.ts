// Names a model or provider from its identifier. Catalog labels always win; this only fills a gap.

const BRANDS: Readonly<Record<string, string>> = {
    xiaomi: "Xiaomi",
    mimo: "MiMo",
    deepseek: "DeepSeek",
    minimax: "MiniMax",
    openrouter: "OpenRouter",
    "z.ai": "Z.ai",
    zai: "Z.ai",
    moonshot: "Moonshot AI",
    moonshotai: "Moonshot AI",
    qwen: "Qwen",
    glm: "GLM",
    kimi: "Kimi",
};

function upperWords(token: string): string {
    return token.replace(/[a-z]+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1));
}

/** The brand casing for a provider or maker identifier, when the identifier is one Vera knows. */
export function brandName(value: string): string | undefined {
    return BRANDS[value.trim().toLowerCase()];
}

/**
 * A readable name for a model id such as "mimo-v2.5-pro" or "qwen3.6-35b-a3b".
 * Known brands keep their own casing; everything else is capitalized word by word.
 */
export function modelNameFromId(id: string): string {
    return id
        .split(/[-/_\s]+/)
        .filter((token) => token.length > 0)
        .map((token) => {
            const lower = token.toLowerCase();
            const brand = BRANDS[lower];
            if (brand !== undefined) return brand;
            const prefixed = /^([a-z]+)(\d.*)$/.exec(lower);
            const prefixBrand = prefixed === null ? undefined : BRANDS[prefixed[1]!];
            if (prefixBrand !== undefined) return `${prefixBrand}${upperWords(prefixed![2]!)}`;
            return upperWords(token);
        })
        .join(" ");
}

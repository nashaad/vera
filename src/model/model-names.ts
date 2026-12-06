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
    openai: "OpenAI",
    oai: "OpenAI",
    gpt: "GPT",
    anthropic: "Anthropic",
    claude: "Claude",
    google: "Google",
    gemini: "Gemini",
    gemma: "Gemma",
    meta: "Meta",
    llama: "Llama",
    mistral: "Mistral",
    mixtral: "Mixtral",
    xai: "xAI",
    grok: "Grok",
    microsoft: "Microsoft",
    phi: "Phi",
    amazon: "Amazon",
    nova: "Nova",
    cohere: "Cohere",
    command: "Command",
    nvidia: "Nvidia",
    groq: "Groq",
    cerebras: "Cerebras",
    perplexity: "Perplexity",
};

function upperWords(token: string): string {
    return token.replace(/[a-z]+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1));
}

function tokenName(token: string): string {
    const lower = token.toLowerCase();
    const brand = BRANDS[lower];
    if (brand !== undefined) return brand;
    const prefixed = /^([a-z]+)(\d.*)$/.exec(lower);
    const prefixBrand = prefixed === null ? undefined : BRANDS[prefixed[1]!];
    if (prefixBrand !== undefined) return `${prefixBrand}${upperWords(prefixed![2]!)}`;
    return upperWords(token);
}

/** The brand casing for a provider or maker identifier, when the identifier is one Vera knows. */
export function brandName(value: string): string | undefined {
    return BRANDS[value.trim().toLowerCase()];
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

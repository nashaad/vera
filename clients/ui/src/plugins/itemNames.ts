const ID_SHAPED = /^[a-z0-9_.-]+$/;
const LEADING_VERA = /^vera\./;

const WORD_NAMES: ReadonlyMap<string, string> = new Map([
    ["deepwiki", "DeepWiki"],
    ["github", "GitHub"],
    ["vscode", "VS Code"],
    ["mcp", "MCP"],
    ["html", "HTML"],
    ["btw", "BTW"],
    ["api", "API"],
    ["ui", "UI"],
]);

// Id-shaped names become words; any other name is already a display name and comes back as it is.
export function itemName(name: string): string {
    if (!ID_SHAPED.test(name)) return name;
    const words = name.replace(LEADING_VERA, "").split(/[-_.]+/).filter((word) => word.length > 0);
    if (words.length === 0) return name;
    return words.map(wordName).join(" ");
}

function wordName(word: string): string {
    const known = WORD_NAMES.get(word);
    if (known !== undefined) return known;
    return word.charAt(0).toUpperCase() + word.slice(1);
}

export interface WikiTarget {
    title: string;
    blockId: string | null;
    heading: string | null;
    label: string | null;
    titleEnd: number;
    labelStart: number | null;
    blockIdStart: number | null;
}

export function escapeWikiTitle(title: string): string {
    return title.replace(/[\\#\]|]/g, "\\$&");
}

export function parseWikiTarget(target: string): WikiTarget | null {
    let firstHash = -1;
    let lastHash = -1;
    let pipe = -1;
    for (let index = 0; index < target.length; index++) {
        const character = target[index]!;
        if (character === "\r" || character === "\n" || character === "]") return null;
        if (character === "\\") {
            const escaped = target[index + 1];
            if (escaped === undefined || !"\\#]|".includes(escaped)) return null;
            index++;
        } else if (pipe < 0 && character === "|") {
            pipe = index;
        } else if (pipe < 0 && character === "#") {
            if (firstHash < 0) firstHash = index;
            lastHash = index;
        }
    }
    const titleEnd = firstHash < 0 ? (pipe < 0 ? target.length : pipe) : firstHash;
    if (titleEnd === 0) return null;
    const decode = (value: string) => value.replace(/\\([\\#\]|])/g, "$1");
    const title = decode(target.slice(0, titleEnd));
    const end = pipe < 0 ? target.length : pipe;
    const lastPart = lastHash < 0 ? null : target.slice(lastHash + 1, end);
    const block = lastPart === null ? null : /^\^([A-Za-z0-9-]+)$/.exec(lastPart);
    return {
        title,
        blockId: block?.[1] ?? null,
        heading: lastPart === null || block ? null : decode(lastPart),
        label: pipe < 0 ? null : decode(target.slice(pipe + 1)),
        titleEnd,
        labelStart: pipe < 0 ? null : pipe + 1,
        blockIdStart: block ? lastHash + 2 : null,
    };
}

// Also reads `#Heading` and `#^id`, which point into the note that holds them and so have an empty title.
export function parseLinkTarget(target: string): WikiTarget | null {
    if (!target.startsWith("#")) return parseWikiTarget(target);
    const parsed = parseWikiTarget(`_${target}`);
    if (!parsed || !(parsed.blockId || parsed.heading)) return null;
    return {
        ...parsed,
        title: "",
        titleEnd: 0,
        labelStart: parsed.labelStart === null ? null : parsed.labelStart - 1,
        blockIdStart: parsed.blockIdStart === null ? null : parsed.blockIdStart - 1,
    };
}

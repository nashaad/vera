export interface WikiDisplay {
    from: number;
    to: number;
    labelFrom: number;
    labelTo: number;
    escapes: number[];
}

export function* wikiDisplays(line: string): Iterable<WikiDisplay> {
    const pattern = /\[\[((?:\\.|[^\\\]\r\n])+)\]\]/g;
    for (const match of line.matchAll(pattern)) {
        const from = match.index;
        const to = from + match[0].length;
        if (line[from - 1] === "!" || line[from - 1] === "[" || line[to] === "(" || line[to] === "]") continue;
        let slashes = 0;
        for (let index = from - 1; index >= 0 && line[index] === "\\"; index--) slashes++;
        if (slashes % 2 !== 0) continue;
        const target = match[1]!;
        let pipe = -1;
        let block = -1;
        let valid = true;
        for (let index = 0; index < target.length; index++) {
            const character = target[index];
            if (character === "\\") {
                if (!"\\#]|".includes(target[index + 1] ?? "")) { valid = false; break; }
                index++;
            } else if (character === "[") {
                valid = false;
                break;
            } else if (character === "|" && pipe < 0) {
                pipe = index;
            } else if (character === "#" && pipe < 0 && /^\^[A-Za-z0-9-]+$/.test(target.slice(index + 1))) {
                block = index;
            }
        }
        if (!valid || pipe === 0 || pipe === target.length - 1) continue;
        const labelStart = pipe < 0 ? 0 : pipe + 1;
        const labelEnd = pipe < 0 && block >= 0 ? block : target.length;
        if (labelStart >= labelEnd) continue;
        const labelFrom = from + 2 + labelStart;
        const labelTo = from + 2 + labelEnd;
        const escapes: number[] = [];
        for (let index = labelStart; index < labelEnd; index++) {
            if (target[index] === "\\") {
                escapes.push(from + 2 + index);
                index++;
            }
        }
        yield { from, to, labelFrom, labelTo, escapes };
    }
}

export interface CalloutHeader {
    tone: "note" | "tip" | "warning" | "danger" | "quote";
    kind: string;
    markerFrom: number;
    markerTo: number;
    titleFrom: number;
    titleTo: number;
}

export function calloutHeader(line: string): CalloutHeader | null {
    const match = /^( {0,3}>[ \t]*)\[!([A-Za-z0-9_-]+)\]([+-]?)(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    if (!match?.[1] || !match[2]) return null;
    const kind = match[2];
    const name = kind.toLowerCase();
    let tone: CalloutHeader["tone"] = "note";
    if (["tip", "hint", "important", "success", "check", "done"].includes(name)) tone = "tip";
    else if (["warning", "caution", "attention", "question", "help", "faq"].includes(name)) tone = "warning";
    else if (["danger", "error", "failure", "fail", "missing", "bug"].includes(name)) tone = "danger";
    else if (["quote", "cite"].includes(name)) tone = "quote";
    const markerFrom = match[1].length;
    const markerTo = markerFrom + 3 + kind.length + (match[3]?.length ?? 0);
    const title = match[4] ?? "";
    const titleFrom = title ? line.indexOf(title, markerTo) : markerTo;
    return { tone, kind, markerFrom, markerTo, titleFrom, titleTo: titleFrom + title.length };
}

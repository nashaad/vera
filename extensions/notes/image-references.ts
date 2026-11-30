import { GFM, parser } from "@lezer/markdown";
import { decodeTablePipes } from "../../packages/notes/src/table-escaping.ts";
import { parseWikiTarget } from "./link-target.ts";
import { wikiTableCells, type WikiTableCell } from "./store/wiki-table-cells.ts";

export function imageReferences(text: string): readonly string[] {
    const tree = parser.configure(GFM).parse(text);
    const definitions = new Map<string, string>();
    const refs: string[] = [];
    let cells: Generator<WikiTableCell> | undefined;
    let cell: WikiTableCell | undefined;
    const hasCrlf = text.includes("\r\n");
    let firstImage: WikiTableCell | undefined;
    let lastImageFrom = -1;
    let lastImageTo = -1;
    const label = (value: string): string => unescapeMarkdown(value).trim().replace(/\s+/g, " ").toLowerCase();
    tree.iterate({
        enter(node) {
            if (hasCrlf && node.name === "Image" && text.startsWith("![[", node.from) && text.startsWith("]]", node.to - 2)
                && text.slice(node.from, node.to).includes("\\|")) {
                if (!firstImage) firstImage = { from: node.from, to: node.to };
                lastImageFrom = node.from;
                lastImageTo = node.to;
            }
            if (node.name !== "LinkReference") return;
            const name = node.node.getChild("LinkLabel");
            const url = node.node.getChild("URL");
            if (name === null || url === null) return;
            const key = label(text.slice(name.from + 1, name.to - 1));
            if (!definitions.has(key)) definitions.set(key, destination(text.slice(url.from, url.to)));
        },
    });
    tree.iterate({
        enter(node) {
            if (node.name !== "Image") return;
            const source = text.slice(node.from, node.to);
            const wiki = /^!\[\[([^\]\r\n]+)\]\]$/.exec(source);
            if (wiki?.[1]) {
                const decoded = decodeTablePipes(wiki[1]);
                let inTableCell = false;
                if (decoded !== wiki[1]) {
                    if (hasCrlf) {
                        if (!cells) {
                            const candidates = firstImage ? [firstImage, { from: lastImageFrom, to: lastImageTo }] : [];
                            cells = wikiTableCells(text, candidates, "span");
                            cell = cells.next().value;
                        }
                        while (cell && cell.to <= node.from) cell = cells!.next().value;
                        inTableCell = cell !== undefined && cell.from <= node.from && node.to <= cell.to;
                    } else {
                        let parent = node.node.parent;
                        while (parent && parent.name !== "TableCell") parent = parent.parent;
                        inTableCell = parent !== null;
                    }
                }
                const target = inTableCell ? decoded : wiki[1];
                const path = target.split("|")[0]?.trim();
                if (path && !parseWikiTarget(target)?.blockId) refs.push(path);
                return false;
            }
            const url = node.node.getChild("URL");
            if (url !== null) {
                refs.push(destination(text.slice(url.from, url.to)));
                return false;
            }
            const marks = node.node.getChildren("LinkMark");
            const close = marks.find(mark => text.slice(mark.from, mark.to) === "]");
            if (close === undefined) return false;
            const reference = node.node.getChild("LinkLabel");
            const explicit = reference === null ? "" : text.slice(reference.from + 1, reference.to - 1);
            const name = explicit || text.slice(node.from + 2, close.from);
            const target = definitions.get(label(name));
            if (target !== undefined) refs.push(target);
            return false;
        },
    });
    return [...new Set(refs)];
}

function destination(value: string): string {
    const inner = value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1) : value;
    return unescapeMarkdown(inner);
}

function unescapeMarkdown(value: string): string {
    return value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1");
}

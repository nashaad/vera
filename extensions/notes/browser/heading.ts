import { GFM, parser } from "@lezer/markdown";
import { renderTableInline } from "../../../packages/notes/src/table-inline.ts";

const markdown = parser.configure(GFM);

export function headingLine(text: string, heading: string): number {
    const wanted = heading.normalize("NFC").trim().toLowerCase();
    if (!wanted) return 0;
    const tree = markdown.parse(text);
    const cursor = tree.cursor();
    do {
        if (!/^(?:ATX|Setext)Heading[1-6]$/.test(cursor.name)) continue;
        const node = cursor.node;
        const marks = node.getChildren("HeaderMark");
        let from = node.from;
        let to = node.to;
        if (cursor.name.startsWith("ATX")) {
            from = marks[0]?.to ?? from;
            if (marks.length > 1) to = marks[marks.length - 1]!.from;
        } else if (marks.length) {
            to = marks[0]!.from;
        }
        const element = document.createElement("span");
        renderTableInline(element, text.slice(from, to).trim(), 0);
        if ((element.textContent ?? "").normalize("NFC").trim().toLowerCase() === wanted) {
            return (text.slice(0, node.from).match(/\n/g) ?? []).length;
        }
    } while (cursor.next());
    return 0;
}

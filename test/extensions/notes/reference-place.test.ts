import { expect, test } from "bun:test";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { GFM, parser } from "@lezer/markdown";
import { notesFlavor } from "../../../packages/markdown-editor/src/flavor.ts";
import { referencePlace } from "../../../clients/ui/src/pages/arc/arc-editor-input.ts";
import { insertReferences } from "../../../clients/ui/src/pages/arc/arc-image-upload.ts";
import { IMAGE_SAMPLES, TABLE_SAMPLE, tableShape } from "./image-samples.ts";

const NAME = "pasted-20261219-125004.webp";
const REFERENCE = `![](arc-image:${NAME})`;

function imageNodes(text: string): string[] {
    const found: string[] = [];
    parser.configure(GFM).parse(text).iterate({
        enter(node) {
            if (node.name === "Image") found.push(text.slice(node.from, node.to));
        },
    });
    return found;
}

for (const [name, text] of Object.entries(IMAGE_SAMPLES)) {
    test(`a reference placed at every offset of ${name} parses as an image`, () => {
        const state = EditorState.create({ doc: text, extensions: [markdown({ base: markdownLanguage, extensions: notesFlavor })] });
        const lost: string[] = [];
        for (let at = 0; at <= text.length; at++) {
            const place = referencePlace(state, at, at);
            const inserted = insertReferences(text, place.start, place.end, [REFERENCE], place.blankLineBefore).text;
            if (!imageNodes(inserted).includes(REFERENCE)) lost.push(JSON.stringify(inserted));
        }
        expect(lost).toEqual([]);
    });
}

test("a reference placed at any offset around a table leaves the table as it was", () => {
    const state = EditorState.create({ doc: TABLE_SAMPLE, extensions: [markdown({ base: markdownLanguage, extensions: notesFlavor })] });
    const broken: string[] = [];
    for (let at = 0; at <= TABLE_SAMPLE.length; at++) {
        const place = referencePlace(state, at, at);
        const inserted = insertReferences(TABLE_SAMPLE, place.start, place.end, [REFERENCE], place.blankLineBefore).text;
        if (tableShape(inserted).join() !== "2,2") broken.push(JSON.stringify(inserted));
    }
    expect(broken).toEqual([]);
});

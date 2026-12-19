import { expect, test } from "bun:test";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { notesFlavor } from "../../../packages/markdown-editor/src/flavor.ts";
import { imagePlaceNear } from "../../../packages/markdown-editor/src/image-place.ts";
import { IMAGE_SAMPLES, TABLE_SAMPLE, tableShape } from "./image-samples.ts";
import { imageReferences } from "../../../extensions/notes/image-references.ts";

const NAME = "pasted-20261219-125004.webp";

for (const [name, text] of Object.entries(IMAGE_SAMPLES)) {
    test(`an image put anywhere in ${name} is still an image to the save`, () => {
        const state = EditorState.create({ doc: text, extensions: [markdown({ base: markdownLanguage, extensions: notesFlavor })] });
        const lost: string[] = [];
        for (let at = 0; at <= text.length; at++) {
            const place = imagePlaceNear(state, at) ?? { at, before: "", after: "" };
            const saved = text.slice(0, place.at) + place.before + `![](${NAME})` + place.after + text.slice(place.at);
            if (!imageReferences(saved).includes(NAME)) lost.push(JSON.stringify(saved));
        }
        expect(lost).toEqual([]);
    });
}

test("an image put anywhere around a table leaves its rows and columns as they were", () => {
    const state = EditorState.create({ doc: TABLE_SAMPLE, extensions: [markdown({ base: markdownLanguage, extensions: notesFlavor })] });
    const broken: string[] = [];
    for (let at = 0; at <= TABLE_SAMPLE.length; at++) {
        const place = imagePlaceNear(state, at) ?? { at, before: "", after: "" };
        const saved = TABLE_SAMPLE.slice(0, place.at) + place.before + `![](${NAME})` + place.after + TABLE_SAMPLE.slice(place.at);
        if (tableShape(saved).join() !== "2,2") broken.push(JSON.stringify(saved));
    }
    expect(broken).toEqual([]);
});

test("an image put inside a table cell stays in the cell", () => {
    const state = EditorState.create({ doc: TABLE_SAMPLE, extensions: [markdown({ base: markdownLanguage, extensions: notesFlavor })] });
    expect(imagePlaceNear(state, TABLE_SAMPLE.indexOf("two") + 3)).toBeUndefined();
});

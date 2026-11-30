import { describe, expect, test } from "bun:test";
import { imageReferences, markdownFiles, prepareImport } from "../../../extensions/notes/browser/import-files.ts";

function file(path: string, content: string | Uint8Array): File {
    const name = path.split("/").at(-1)!;
    const result = new File([content], name);
    Object.defineProperty(result, "webkitRelativePath", { value: path });
    return result;
}

describe("Notes file import", () => {
    test("finds Markdown and wiki image references, not examples in code", () => {
        const text = [
            "![One](./map.png)",
            "![Two](<images/north coast.jpg> \"Coast\")",
            "![Three][coast] ![four][] ![five]",
            "![[images/crow.png|Crow]]",
            "`![example](not-inline.png)`",
            "```md",
            "![example](not-fenced.png)",
            "```",
            "[coast]: ./images/south.png",
            "[four]: ./images/four.png",
            "[five]: ./images/five.png",
        ].join("\n");
        expect(imageReferences(text)).toEqual([
            "./map.png", "images/north coast.jpg", "./images/south.png",
            "./images/four.png", "./images/five.png", "images/crow.png",
        ]);
    });

    test("preserves UTF-8 bytes and chooses only referenced files relative to the selected note", async () => {
        const text = "\uFEFF# Map\r\n![Crow](./crow.png)\r\n![Coast](images/north%20coast.jpg)\r\n";
        const markdown = file("root/folder/map.md", text);
        const crow = file("root/folder/crow.png", "crow");
        const coast = file("root/folder/images/north coast.jpg", "coast");
        const unreferenced = file("root/folder/images/unused.png", new Uint8Array(10 * 1024 * 1024 + 1));
        const other = file("root/other.md", "other");
        const files = [markdown, crow, coast, unreferenced, other];
        expect(markdownFiles(files)).toEqual([markdown, other]);
        const result = await prepareImport(markdown, files, true);
        expect(result.text).toBe(text);
        expect(result.sourcePath).toBe("folder/map.md");
        expect(new TextEncoder().encode(result.text)).toEqual(new TextEncoder().encode(text));
        expect(result.images).toEqual([{ path: "./crow.png", file: crow }, { path: "images/north%20coast.jpg", file: coast }]);
    });

    test("flat selections only match images beside the Markdown file", async () => {
        const markdown = file("root/map.md", "![one](./one.png) ![two](nested/two.png)");
        const one = file("root/one.png", "one");
        const two = file("root/two.png", "two");
        const result = await prepareImport(markdown, [markdown, one, two], false);
        expect(result.images).toEqual([{ path: "./one.png", file: one }]);
    });

    test("rejects oversized selected Markdown and referenced images before reading images", async () => {
        const tooLarge = file("root/large.md", new Uint8Array(1024 * 1024 + 1));
        await expect(prepareImport(tooLarge, [tooLarge], true)).rejects.toThrow("1 MiB");
        const markdown = file("root/map.md", "![large](large.png)");
        const image = file("root/large.png", new Uint8Array(10 * 1024 * 1024 + 1));
        await expect(prepareImport(markdown, [markdown, image], true)).rejects.toThrow("10 MiB");
    });

    test("bounds image count and total size without reading image bodies", async () => {
        const makeFiles = (count: number, size: number) => Array.from({ length: count }, (_, index) => {
            const image = file(`root/i${index}.png`, "");
            Object.defineProperty(image, "size", { value: size, configurable: true });
            Object.defineProperty(image, "arrayBuffer", { value: () => { throw new Error("image was read"); } });
            return image;
        });
        const references = (count: number) => Array.from({ length: count }, (_, index) => `![i](i${index}.png)`).join(" ");
        const countNote = file("root/map.md", references(201));
        const countImages = makeFiles(201, 0);
        await expect(prepareImport(countNote, [countNote, ...countImages], true)).rejects.toThrow("200 images");
        const sizeNote = file("root/map.md", references(13));
        const sizeImages = makeFiles(13, 10 * 1024 * 1024);
        await expect(prepareImport(sizeNote, [sizeNote, ...sizeImages], true)).rejects.toThrow("128 MiB");
        Object.defineProperty(sizeImages[12]!, "size", { value: 8 * 1024 * 1024 });
        expect((await prepareImport(sizeNote, [sizeNote, ...sizeImages], true)).images).toHaveLength(13);
    });

    test("refuses referenced images in Markdown-named directories", async () => {
        const markdown = file("root/map.md", "![a](assets.Md/a.png)");
        const image = file("root/assets.Md/a.png", "image");
        await expect(prepareImport(markdown, [markdown, image], true)).rejects.toThrow("Markdown directory");
        const nested = file("root/assets.md/map.md", "![a](a.png)");
        await expect(prepareImport(nested, [nested, file("root/assets.md/a.png", "image")], true)).rejects.toThrow("Markdown directory");
    });

    test("bounds imported paths by UTF-8 bytes", async () => {
        const name = `${"é".repeat(510)}.png`;
        const markdown = file("root/map.md", `![image](${name})`);
        const image = file(`root/${name}`, "image");
        expect((await prepareImport(markdown, [markdown, image], true)).images).toHaveLength(1);
        const longName = `é${name}`;
        const longMarkdown = file("root/map.md", `![image](${longName})`);
        await expect(prepareImport(longMarkdown, [longMarkdown, file(`root/${longName}`, "image")], true)).rejects.toThrow("1,024 UTF-8 bytes");
        const longSource = file(`root/${"a".repeat(1022)}.md`, "");
        await expect(prepareImport(longSource, [longSource], true)).rejects.toThrow("1,024 UTF-8 bytes");
    });

    test("refuses invalid UTF-8 rather than changing bytes", async () => {
        const markdown = file("root/map.md", new Uint8Array([0xff, 0xfe]));
        await expect(prepareImport(markdown, [markdown], true)).rejects.toThrow("valid UTF-8");
    });

    test("rejects selected referenced files that collide portably", async () => {
        for (const [a, b] of [["A.png", "a.png"], ["é.png", "e\u0301.png"], ["a.png", "a.png/b.png"], ["a.png/b.png", "a.png"]]) {
            const markdown = file("root/notes/map.md", `![a](${a}) ![b](${b})`);
            await expect(prepareImport(markdown, [markdown, file(`root/notes/${a}`, "a"), file(`root/notes/${b}`, "b")], true)).rejects.toThrow("duplicate upload path");
        }
    });

    test("leaves remote and missing images unlinked", async () => {
        const markdown = file("root/map.md", "![a](https://example.test/a.png) ![b](missing.png) ![c](../escape.png)");
        const other = file("other/escape.png", "other");
        const result = await prepareImport(markdown, [markdown, other], true);
        expect(result.images).toEqual([]);
    });
});

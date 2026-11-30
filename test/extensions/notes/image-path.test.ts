import { expect, test } from "bun:test";
import { resolveImagePath, sourcePathValid } from "../../../extensions/notes/image-path.ts";
import { MAX_IMAGE_PATH_BYTES } from "../../../extensions/notes/limits.ts";

test("resolves image references inside the selected root", () => {
    expect(resolveImagePath("notes/crow.md", "../assets/crow%20map.png?size=2#top")).toBe("assets/crow map.png");
    expect(resolveImagePath("crow.md", "./crow.png")).toBe("crow.png");
    expect(() => resolveImagePath("crow.md", "../crow.png")).toThrow();
    expect(() => resolveImagePath("notes/crow.md", "%2e%2e/%2e%2e/crow.png")).toThrow();
    expect(() => resolveImagePath("crow.md", "https://example.com/crow.png")).toThrow();
    expect(sourcePathValid("notes/crow.md")).toBe(true);
    expect(sourcePathValid("../crow.md")).toBe(false);
});

test("refuses image paths inside Markdown-named directories", () => {
    expect(() => resolveImagePath("note.md", "folder.Md/a.png")).toThrow("Markdown directory");
    expect(() => resolveImagePath("folder.md/note.md", "a.png")).toThrow("Markdown directory");
    expect(resolveImagePath("note.md", "folder.md-assets/a.png")).toBe("folder.md-assets/a.png");
});

test("bounds source, reference and resolved paths in UTF-8 bytes", () => {
    const source = `${"a".repeat(MAX_IMAGE_PATH_BYTES - 3)}.md`;
    expect(sourcePathValid(source)).toBe(true);
    expect(sourcePathValid(`a${source}`)).toBe(false);
    const reference = `${"é".repeat(510)}.png`;
    expect(Buffer.byteLength(reference)).toBe(MAX_IMAGE_PATH_BYTES);
    expect(resolveImagePath("n.md", reference)).toBe(reference);
    expect(() => resolveImagePath("n.md", `é${reference}`)).toThrow("1,024 byte limit");
    expect(() => resolveImagePath(`${"d".repeat(1017)}/n.md`, "foo.png")).toThrow();
});

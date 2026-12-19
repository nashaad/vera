import { expect, test } from "bun:test";
import { arcImageText } from "../../clients/ui/src/pages/arc/arc-image-text.ts";
import { MAX_IMAGES_PER_INSERT, insertReferences, insertionRange, pickImageFiles, pickedNotice, wordEnd } from "../../clients/ui/src/pages/arc/arc-image-upload.ts";

const REF = "![](arc-image:" + "f".repeat(64) + ".webp)";
const OTHER = "![](arc-image:" + "e".repeat(64) + ".webp)";

test("a reference goes on its own line at the cursor and a newline follows it", () => {
    expect(insertReferences("", 0, 0, [REF])).toEqual({ text: REF + "\n", caret: REF.length });
    expect(insertReferences("Intro text", 5, 5, [REF]).text).toBe("Intro\n" + REF + "\n text");
    expect(insertReferences("A\nB", 2, 2, [REF]).text).toBe("A\n" + REF + "\nB");
    const middle = insertReferences("Intro text", 5, 5, [REF]);
    expect(middle.caret).toBe("Intro\n".length + REF.length);
});

test("a cursor inside a word moves to the end of the word so typed text stays whole", () => {
    expect(insertReferences("charlie", 3, 3, [REF]).text).toBe("charlie\n" + REF + "\n");
    expect(insertReferences("chaXYrlie", 5, 5, [REF]).text).toBe("chaXYrlie\n" + REF + "\n");
});

test("several references are placed as consecutive lines", () => {
    expect(insertReferences("", 0, 0, [REF, OTHER]).text).toBe(REF + "\n" + OTHER + "\n");
});

test("a selection is replaced and out-of-range offsets are clamped", () => {
    expect(insertReferences("abc\ndef", 0, 3, [REF]).text).toBe(REF + "\ndef");
    expect(insertReferences("abc", 99, 120, [REF]).text).toBe("abc\n" + REF + "\n");
    expect(insertReferences("abc", -4, -1, [REF]).text).toBe(REF + "\nabc");
});

test("text typed during an upload moves the insertion to the live caret", () => {
    const captured = { value: "Hello", range: { start: 5, end: 5 } };
    expect(insertionRange(captured, "Hello", undefined)).toEqual({ start: 5, end: 5 });
    expect(insertionRange(captured, "Hello!!", { start: 7, end: 7 })).toEqual({ start: 7, end: 7 });
    expect(insertionRange(captured, "Hello!!", undefined)).toEqual({ start: 5, end: 5 });
});

test("dropped files keep only images, count the rest, and cap the batch", () => {
    const image = (name: string) => new File(["x"], name, { type: "image/png" });
    const text = new File(["x"], "notes.txt", { type: "text/plain" });
    const many = Array.from({ length: MAX_IMAGES_PER_INSERT + 2 }, (_, index) => image(`${index}.png`));
    const picked = pickImageFiles([image("a.png"), text, image("b.jpg")]);
    expect(picked.images.map((file) => file.name)).toEqual(["a.png", "b.jpg"]);
    expect(pickedNotice(picked)).toBe("1 file was not PNG, JPEG, GIF or WebP images and was skipped.");
    const capped = pickImageFiles(many);
    expect(capped.images.length).toBe(MAX_IMAGES_PER_INSERT);
    expect(capped.overflow).toBe(2);
    expect(pickedNotice(capped)).toBe(`Only the first ${MAX_IMAGES_PER_INSERT} images were added.`);
    expect(pickedNotice(pickImageFiles([image("a.png")]))).toBeUndefined();
});

test("list, comment and event text shows each stored image as a word", () => {
    expect(arcImageText(REF)).toBe("Image");
    expect(arcImageText("Plan " + REF + " done")).toBe("Plan Image done");
    expect(arcImageText("No images")).toBe("No images");
});

test("blankLineBefore leaves a blank line between the text and the references", () => {
    expect(insertReferences("Para", 4, 4, [REF], true).text).toBe("Para\n\n" + REF + "\n");
    expect(insertReferences("Para\n", 5, 5, [REF], true).text).toBe("Para\n\n" + REF + "\n");
    expect(insertReferences("Para\n\nNext", 6, 6, [REF], true).text).toBe("Para\n\n" + REF + "\nNext");
    expect(insertReferences("", 0, 0, [REF], true).text).toBe(REF + "\n");
});

test("wordEnd moves an offset inside a word to the word's end and leaves other offsets alone", () => {
    expect(wordEnd("charlie", 3)).toBe(7);
    expect(wordEnd("charlie", 7)).toBe(7);
    expect(wordEnd("a b", 1)).toBe(1);
    expect(wordEnd("a b", 2)).toBe(2);
    expect(wordEnd("abc", 0)).toBe(0);
});

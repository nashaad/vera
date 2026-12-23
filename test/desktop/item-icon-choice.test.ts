import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ITEM_PICTURES, itemPicture, normaliseItemName } from "../../clients/ui/src/plugins/itemIconChoice.ts";

const FALLBACKS = ["built-in-1", "built-in-2", "built-in-3", "built-in-4", "built-in-5", "built-in-6", "built-in-7", "built-in-8"];

function pictureFiles(): string[] {
    return readdirSync(join(import.meta.dir, "../../clients/ui/src/plugins/item-icons"))
        .filter((file) => file.endsWith(".svg"))
        .map((file) => file.slice(0, -".svg".length));
}

describe("itemPicture", () => {
    test("an exact name gets its own picture", () => {
        expect(itemPicture("arc-health")).toBe("arc-health");
        expect(itemPicture("Arc Health")).toBe("arc-health");
        expect(itemPicture("  arc_health ")).toBe("arc-health");
    });

    test("a mapped id gets the picture it is listed with", () => {
        expect(itemPicture("excalidraw-whiteboard")).toBe("whiteboard");
        expect(itemPicture("vera.arc")).toBe("arc");
        expect(itemPicture("vera.view-image")).toBe("view-image");
    });

    test("the same name always gets the same picture", () => {
        expect(itemPicture("acme-sync")).toBe(itemPicture("acme-sync"));
        expect(itemPicture("Acme Sync")).toBe(itemPicture("acme-sync"));
    });

    test("unknown names spread over more than one fallback picture", () => {
        const pictures = new Set(Array.from({ length: 64 }, (_, index) => itemPicture(`third-party-${index}`)));
        expect(pictures.size).toBeGreaterThan(1);
        for (const picture of pictures) expect(FALLBACKS).toContain(picture);
    });

    test("normalises names to lower-case hyphenated words", () => {
        expect(normaliseItemName("  Vera.Arc Health!  ")).toBe("arc-health");
    });
});

describe("picture files", () => {
    test("every picture the choice can return has a file", () => {
        const files = new Set(pictureFiles());
        for (const picture of ITEM_PICTURES) expect(files.has(picture)).toBe(true);
    });

    test("every picture file is a choice the code can return", () => {
        const pictures = new Set<string>(ITEM_PICTURES);
        for (const file of pictureFiles()) expect(pictures.has(file)).toBe(true);
    });
});

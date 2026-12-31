import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ITEM_PICTURES, itemPicture, normaliseItemName } from "../../clients/ui/src/plugins/itemIconChoice.ts";

const FALLBACKS = ["built-in-1", "built-in-2", "built-in-3", "built-in-4", "built-in-5", "built-in-6", "built-in-7", "built-in-8", "built-in-9"];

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
        expect(itemPicture("deepwiki-help")).toBe("deepwiki");
        expect(itemPicture("night-owl-theme")).toBe("theme");
    });

    test("a name with no picture of its own takes the drawing its words name", () => {
        expect(itemPicture("release-radar")).toBe("release-notes");
        expect(itemPicture("changelog-bot")).toBe("release-notes");
        expect(itemPicture("weekly-digest")).toBe("weekly-review");
        expect(itemPicture("team-calendar-sync")).toBe("weekly-review");
        expect(itemPicture("meeting-recap")).toBe("meeting-notes");
        expect(itemPicture("trip-itinerary")).toBe("trip-planner");
        expect(itemPicture("travel-tips")).toBe("trip-planner");
        expect(itemPicture("desktop-trial-kit")).toBe("desktop-trial");
        expect(itemPicture("docs-lint")).toBe("check-docs");
        expect(itemPicture("publish-to-blog")).toBe("publish-post");
        expect(itemPicture("github-sync")).toBe("github");
        expect(itemPicture("linear-triage")).toBe("linear");
    });

    test("the word table matches whole words only", () => {
        expect(itemPicture("postgres-tools")).not.toBe("publish-post");
        expect(itemPicture("tripwire")).not.toBe("trip-planner");
    });

    test("an exact picture name wins over the word table", () => {
        expect(itemPicture("release-notes")).toBe("release-notes");
        expect(itemPicture("slack")).toBe("slack");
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

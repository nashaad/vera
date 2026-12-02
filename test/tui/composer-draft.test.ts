import { expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiComposer } from "../../clients/tui/composer.ts";

test("draft snapshots restore exact tracked markers without removal callbacks", async () => {
    const setup = await createTestRenderer({ width: 100, height: 8 });
    const composer = createTuiComposer(setup.renderer, () => {});
    setup.renderer.root.add(composer);
    composer.focus();
    const removed: string[] = [];
    composer.onImageChipRemoved = (id) => removed.push(id);
    try {
        const blank = composer.snapshotDraft();
        composer.insertComposerText("[Image 1] literal ");
        composer.attachImageChip("first");
        const pasted = "crow ".repeat(60);
        await setup.mockInput.pasteBracketedText(pasted);
        composer.attachImageChip("second");
        composer.cursorOffset = 5;
        const draft = composer.snapshotDraft();
        const expectedText = composer.plainText;
        const expectedExpanded = composer.expandedText(false);
        const expectedMarks = composer.extmarks.getAll().map(({ start, end }) => ({ start, end }));
        composer.restoreDraft(blank);
        expect(composer.plainText).toBe("");
        expect(composer.extmarks.getAll()).toHaveLength(0);
        composer.restoreDraft(draft);
        expect(composer.plainText).toBe(expectedText);
        expect(composer.cursorOffset).toBe(5);
        expect(composer.expandedText(false)).toBe(expectedExpanded);
        expect(composer.imageChipRequestIds()).toEqual(["first", "second"]);
        expect(composer.extmarks.getAll().map(({ start, end }) => ({ start, end }))).toEqual(expectedMarks);
        composer.restoreDraft(draft);
        expect(composer.extmarks.getAll()).toHaveLength(expectedMarks.length);
        composer.removeImageChip("first");
        expect(composer.expandedText(false)).toContain(pasted);
        expect(removed).toEqual([]);
        composer.restoreDraft(draft);
        expect(composer.imageChipRequestIds()).toEqual(["first", "second"]);
    } finally {
        setup.renderer.destroy();
    }
});

test("draft snapshots preserve history navigation and recovered draft", async () => {
    const setup = await createTestRenderer({ width: 80, height: 8 });
    const composer = createTuiComposer(setup.renderer, () => {});
    setup.renderer.root.add(composer);
    composer.focus();
    try {
        composer.setRecoveredPrompts([{ text: "recovered", attachmentIds: ["a"] }]);
        composer.loadSubmittedPrompts([{ text: "older" }]);
        composer.setComposerText("unsent");
        setup.mockInput.pressArrow("up");
        expect(composer.plainText).toBe("recovered");
        const draft = composer.snapshotDraft();
        composer.clearRecoveredPrompts();
        composer.loadSubmittedTexts(["other"]);
        composer.restoreDraft(draft);
        expect(composer.hasRecoveredPrompts()).toBe(true);
        setup.mockInput.pressArrow("up");
        expect(composer.plainText).toBe("older");
        setup.mockInput.pressArrow("down");
        expect(composer.plainText).toBe("recovered");
        setup.mockInput.pressArrow("down");
        expect(composer.plainText).toBe("unsent");
    } finally {
        setup.renderer.destroy();
    }
});

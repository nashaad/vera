import { expect, test } from "bun:test";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { installStyle } from "../../../extensions/notes-source/browser/styles.ts";
import { mount } from "../../../extensions/notes-source/browser/main.ts";

test("source styling uses theme tokens and installs once", () => {
    const cleanup = installDOM();
    try {
        installStyle(document);
        installStyle(document);
        const styles = document.querySelectorAll("#notes-source-style");
        expect(styles.length).toBe(1);
        const css = styles[0]!.textContent!;
        expect(css).toContain("var(--vera-font-code)");
        expect(css).toContain("var(--vera-font-size-code");
        expect(css).toContain("flex-wrap: wrap");
        expect(css).toContain("var(--vera-danger)");
    } finally {
        cleanup();
    }
});

test("source with no selected note shows a themed recovery message", () => {
    const cleanup = installDOM();
    try {
        const root = document.createElement("div");
        const stop = mount(root, { api: "/api/" });
        expect(root.querySelector(".notes-source-empty.notes-source-error")?.textContent)
            .toBe("No valid note was selected. Open a note from Notes.");
        expect(root.querySelector("[role=alert]")).not.toBeNull();
        expect(document.querySelector("#notes-source-style")).not.toBeNull();
        stop();
    } finally {
        cleanup();
    }
});

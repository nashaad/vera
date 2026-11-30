import { expect, test } from "bun:test";
import { mount as mountNotes } from "../../../extensions/notes/browser/main.ts";
import { mount as mountSource } from "../../../extensions/notes-source/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const names = ["comment", "string", "number", "keyword", "function", "type", "property", "tag"] as const;

for (const page of ["notes", "source"] as const) {
    test(`@core ${page} page installs syntax color mappings independently`, async () => {
        const restore = installDOM();
        const originalFetch = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL | Request) => {
            const name = new URL(String(input), "https://example.test/").pathname.split("/").pop();
            if (name === "list") return Response.json({ notes: [], next_cursor: null });
            if (name === "editors") return Response.json({ pages: [], nextOffset: null });
            if (name === "editor-default") return Response.json({ editor: null });
            if (name === "read") return Response.json({ rev: 1, title: "Crow", text: "Crow" });
            throw new Error(`Unexpected request: ${name}`);
        }) as typeof fetch;
        let stop: (() => void) | undefined;
        try {
            window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
            const root = document.createElement("div");
            document.body.append(root);
            stop = page === "notes"
                ? mountNotes(root, { api: "https://example.test/", desktop: new FakeDesktop() })
                : mountSource(root, { api: "https://example.test/" });
            await new Promise(resolve => setTimeout(resolve, 30));
            const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules));
            const rootRules = rules.filter((rule): rule is CSSStyleRule => "selectorText" in rule && (rule as CSSStyleRule).selectorText === ":root");
            for (const name of names) {
                expect(rootRules.some(rule => rule.style.getPropertyValue(`--notes-syntax-${name}`).trim() === `var(--vera-syntax-${name})`)).toBe(true);
            }
            if (page === "source") expect(root.querySelector(".cm-editor")).not.toBeNull();
            else expect(root.querySelector(".notes-page")).not.toBeNull();
        } finally {
            stop?.();
            await new Promise(resolve => setTimeout(resolve, 20));
            globalThis.fetch = originalFetch;
            restore();
        }
    });
}

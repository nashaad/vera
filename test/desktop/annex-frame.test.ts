import { describe, expect, test } from "bun:test";

import { FrameGenerations, isAnnexFrameName, isAnnexFrameUrl } from "../../clients/desktop/src/annex-frame.ts";

describe("annex frame validation", () => {
    test("tracks navigation by frame and distinguishes new documents", () => {
        const generations = new FrameGenerations();
        const first = generations.current("1:1");
        generations.changed("1:2", false);
        expect(generations.current("1:1")).toEqual(first);
        generations.changed("1:1", true);
        const sameDocument = generations.current("1:1");
        expect(sameDocument.generation).not.toBe(first.generation);
        expect(sameDocument.documentGeneration).toBe(first.documentGeneration);
        generations.changed("1:1", false);
        expect(generations.current("1:1").documentGeneration).not.toBe(first.documentGeneration);
    });

    test("accepts bounded pane context names", () => {
        expect(isAnnexFrameName("pane-context-crow")).toBe(true);
        expect(isAnnexFrameName(`pane-context-${"a".repeat(243)}`)).toBe(true);
        for (const value of [null, 1, "", "pane-context-", "other-crow", `pane-context-${"a".repeat(244)}`]) {
            expect(isAnnexFrameName(value)).toBe(false);
        }
    });

    test("requires the exact annex origin and allowed pathname", () => {
        const origin = "http://127.0.0.1:8192/";
        for (const path of ["/usage", "/runs", "/x/crow/notes"]) {
            expect(isAnnexFrameUrl(`${origin.slice(0, -1)}${path}?q=1#part`, origin, path)).toBe(true);
        }
        for (const [url, annex, path] of [
            ["about:blank", origin, "/usage"],
            ["http://127.0.0.1:8193/usage", origin, "/usage"],
            ["http://localhost:8192/usage", origin, "/usage"],
            ["http://127.0.0.1:8192/runs", origin, "/usage"],
            ["http://127.0.0.1:8192/x/crow/notes/more", origin, "/x/crow/notes/more"],
            ["http://127.0.0.1:8192/x/crow/", origin, "/x/crow/"],
            ["http://127.0.0.1:8192/usage?x=1", origin, "/usage?x=1"],
            ["not a url", origin, "/usage"],
            ["http://127.0.0.1:8192/usage", "invalid", "/usage"],
            ["file:///usage", "file:///", "/usage"],
        ]) expect(isAnnexFrameUrl(url, annex, path)).toBe(false);
        expect(isAnnexFrameUrl(null, origin, "/usage")).toBe(false);
        expect(isAnnexFrameUrl("http://127.0.0.1:8192/usage", origin, null)).toBe(false);
    });
});

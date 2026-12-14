import { describe, expect, test } from "bun:test";
import { sameChangesQuery, sameCachedPatch, selectChangesPath } from "../../clients/ui/src/session/changes/useChangesData.ts";

describe("changes reload", () => {
    test("distinguishes a soft reload from a different comparison", () => {
        const query = { bridge: {}, folder: "/crew", scope: "branch" as const, destination: "main" };
        expect(sameChangesQuery(query, { ...query })).toBe(true);
        expect(sameChangesQuery(query, { ...query, folder: "/ship" })).toBe(false);
        expect(sameChangesQuery(query, { ...query, destination: "deck" })).toBe(false);
        expect(sameChangesQuery(query, { ...query, scope: "uncommitted" })).toBe(false);
        expect(sameChangesQuery(query, { ...query, bridge: {} })).toBe(false);
    });

    test("retains selection only while its file exists", () => {
        const files = [{ path: "a" }, { path: "b" }];
        expect(selectChangesPath(files, "b")).toBe("b");
        expect(selectChangesPath(files, "gone")).toBe("a");
        expect(selectChangesPath([], "b")).toBeNull();
    });

    test("retains a cached patch only when its content and metadata match", () => {
        const cached = { key: "git:branch:base:a", source: { patch: "patch" }, cut: false, binary: false, diff: { prevName: undefined } };
        expect(sameCachedPatch(cached, { ...cached })).toBe(true);
        expect(sameCachedPatch(cached, { ...cached, source: { patch: "changed" } })).toBe(false);
        expect(sameCachedPatch(cached, { ...cached, cut: true })).toBe(false);
        expect(sameCachedPatch(cached, { ...cached, binary: true })).toBe(false);
        expect(sameCachedPatch(cached, { ...cached, key: "other" })).toBe(false);
        expect(sameCachedPatch(cached, { ...cached, diff: { prevName: "old" } })).toBe(false);
    });
});

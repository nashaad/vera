import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DISCOVERY_LAYOUT, parseDiscoveryLayout, type DiscoveryLayout } from "../../../extensions/notes/discovery-layout-values.ts";
import { readDiscoveryLayout, writeDiscoveryLayout } from "../../../extensions/notes/discovery-layout.ts";

const directories: string[] = [];
function profile(): string {
    const path = mkdtempSync(join(tmpdir(), "notes-discovery-layout-"));
    directories.push(path);
    return path;
}
afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const changed: DiscoveryLayout = {
    treeWidth: 320,
    splitWidth: 600,
    treeShare: 52.5,
    showTree: false,
    showList: true,
    arrange: "stacked",
};

describe("Discovery layout store", () => {
    test("@core the layout is remembered across reads, and a missing file gives the defaults", () => {
        const path = profile();
        expect(readDiscoveryLayout(path)).toEqual(DEFAULT_DISCOVERY_LAYOUT);
        writeDiscoveryLayout(path, changed);
        expect(readDiscoveryLayout(path)).toEqual(changed);
        expect(JSON.parse(readFileSync(join(path, "discovery-layout.json"), "utf8"))).toEqual(changed);
    });

    test("a corrupt or out-of-range file reads as the defaults", () => {
        const path = profile();
        writeFileSync(join(path, "discovery-layout.json"), "{not json");
        expect(readDiscoveryLayout(path)).toEqual(DEFAULT_DISCOVERY_LAYOUT);
        writeFileSync(join(path, "discovery-layout.json"), JSON.stringify({ ...changed, treeWidth: 90 }));
        expect(readDiscoveryLayout(path)).toEqual(DEFAULT_DISCOVERY_LAYOUT);
        writeFileSync(join(path, "discovery-layout.json"), "x".repeat(5000));
        expect(readDiscoveryLayout(path)).toEqual(DEFAULT_DISCOVERY_LAYOUT);
    });

    test("rejects widths outside 200 to 1200 and shares outside 18 to 65", () => {
        for (const value of [199, 1201, 264.5, Number.NaN]) {
            expect(() => parseDiscoveryLayout({ ...changed, treeWidth: value })).toThrow();
            expect(() => parseDiscoveryLayout({ ...changed, splitWidth: value })).toThrow();
        }
        for (const value of [17.9, 65.1, Number.POSITIVE_INFINITY]) {
            expect(() => parseDiscoveryLayout({ ...changed, treeShare: value })).toThrow();
        }
        expect(parseDiscoveryLayout({ ...changed, treeWidth: 200, splitWidth: 1200, treeShare: 65 })).toMatchObject({ treeWidth: 200, splitWidth: 1200, treeShare: 65 });
    });

    test("rejects an extra or missing key, a non-object, an unknown Layout, and both parts off", () => {
        expect(() => parseDiscoveryLayout({ ...changed, extra: 1 })).toThrow();
        const { arrange: _arrange, ...missing } = changed;
        expect(() => parseDiscoveryLayout(missing)).toThrow();
        expect(() => parseDiscoveryLayout(null)).toThrow();
        expect(() => parseDiscoveryLayout([changed])).toThrow();
        expect(() => parseDiscoveryLayout({ ...changed, arrange: "top" })).toThrow();
        expect(() => parseDiscoveryLayout({ ...changed, showTree: false, showList: false })).toThrow();
    });

    test("writing an invalid layout leaves the stored file alone", () => {
        const path = profile();
        writeDiscoveryLayout(path, changed);
        expect(() => writeDiscoveryLayout(path, { ...changed, showList: false, showTree: false })).toThrow();
        expect(readDiscoveryLayout(path)).toEqual(changed);
    });
});

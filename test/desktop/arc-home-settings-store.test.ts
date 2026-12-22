import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ArcHomeSettingsStore, arcHomeSettingsPath } from "../../clients/desktop/src/arc-home-settings-store.ts";
import { DEFAULT_ARC_HOME_SETTINGS, parseArcHomeSettings } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import { isDefaultOrder } from "../../clients/ui/src/pages/arc/home/section-order.ts";
import { NOTE_LIMIT } from "../../src/page-server/note-limit.ts";

function store(): { readonly path: string; readonly value: ArcHomeSettingsStore } {
    const home = mkdtempSync(join(tmpdir(), "vera-arc-home-settings-"));
    const path = arcHomeSettingsPath(home);
    mkdirSync(join(home, "machine", "desktop"), { recursive: true });
    return { path, value: new ArcHomeSettingsStore(path) };
}

function note(index: number, title = `Note ${index}`): { id: string; title: string } {
    return { id: `notes/${index}.md`, title };
}

test("@core arc home settings live beside the sidebar settings", () => {
    expect(arcHomeSettingsPath("/home/crow")).toBe("/home/crow/machine/desktop/arc-home.json");
});

test("@core arc home settings survive a save and a fresh store", () => {
    const { path, value } = store();
    expect(value.read()).toEqual(DEFAULT_ARC_HOME_SETTINGS);
    const settings = {
        order: ["priorities", "warnings", "dependencies", "suggested"],
        open: ["priorities"],
        openInRightPane: true,
        notes: [note(2), note(1)],
    } as const;
    expect(value.save(settings)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify(settings)}\n`);
    expect(new ArcHomeSettingsStore(path).read()).toEqual({
        order: ["priorities", "warnings", "dependencies", "suggested"],
        open: ["priorities"],
        openInRightPane: true,
        notes: [note(2), note(1)],
    });
});

test("a saved file without openInRightPane reads the switch as off, with the rest kept", () => {
    const { path, value } = store();
    writeFileSync(path, JSON.stringify({ order: ["priorities", "warnings", "dependencies", "suggested"], open: ["priorities"] }), "utf8");
    expect(value.read()).toEqual({ ...DEFAULT_ARC_HOME_SETTINGS, order: ["priorities", "warnings", "dependencies", "suggested"], open: ["priorities"] });
});

test("a saved file that still lists the retired sources section loads with the rest kept, and needs no reset", () => {
    const { path, value } = store();
    writeFileSync(path, JSON.stringify({ order: ["sources", "warnings", "dependencies", "suggested", "priorities"], open: ["sources", "warnings"], openInRightPane: false, notes: [] }), "utf8");
    const loaded = value.read();
    expect(loaded.order).toEqual(DEFAULT_ARC_HOME_SETTINGS.order);
    expect(loaded.open).toEqual(["warnings"]);
    expect(isDefaultOrder(loaded.order)).toBe(true);
});

test("a saved file with the retired sources section moved keeps the other sections in their saved order", () => {
    const { path, value } = store();
    writeFileSync(path, JSON.stringify({ order: ["priorities", "sources", "suggested", "warnings", "dependencies"], open: ["priorities"] }), "utf8");
    const loaded = value.read();
    expect(loaded.order).toEqual(["priorities", "suggested", "warnings", "dependencies"]);
    expect(isDefaultOrder(loaded.order)).toBe(false);
});

test("a saved file without notes reads as no notes, with the rest kept", () => {
    const { path, value } = store();
    writeFileSync(path, JSON.stringify({ order: ["priorities", "warnings", "dependencies", "suggested"], open: ["priorities"], openInRightPane: true }), "utf8");
    expect(value.read()).toEqual({
        order: ["priorities", "warnings", "dependencies", "suggested"],
        open: ["priorities"],
        openInRightPane: true,
        notes: [],
    });
});

test("@core a damaged settings file reads as the default and is kept aside", () => {
    const { path, value } = store();
    writeFileSync(path, "{ not json", "utf8");
    expect(value.read()).toEqual(DEFAULT_ARC_HOME_SETTINGS);
    expect(readFileSync(`${path}.bad`, "utf8")).toBe("{ not json");
});

test("a settings file over 16 KiB reads as the default", () => {
    const { path, value } = store();
    writeFileSync(path, JSON.stringify({ order: [], open: [], padding: "x".repeat(16_384) }), "utf8");
    expect(value.read()).toEqual(DEFAULT_ARC_HOME_SETTINGS);
});

test("a save of the wrong shape leaves the file alone", () => {
    const { path, value } = store();
    expect(value.save({ order: ["warnings"], open: [], openInRightPane: false, notes: [] })).toBe(true);
    expect(value.save({ order: "warnings", open: [], openInRightPane: false, notes: [] })).toBe(false);
    expect(new ArcHomeSettingsStore(path).read()).toEqual({ order: ["warnings", "dependencies", "suggested", "priorities"], open: [], openInRightPane: false, notes: [] });
});

test("parseArcHomeSettings drops unknown sections and keeps the first of each duplicate", () => {
    expect(parseArcHomeSettings({ order: ["suggested", "bogus", "warnings", "suggested"], open: ["bogus", "warnings", "warnings"], openInRightPane: false })).toEqual({
        order: ["suggested", "priorities", "warnings", "dependencies"],
        open: ["warnings"],
        openInRightPane: false,
        notes: [],
    });
});

test("parseArcHomeSettings puts a missing section after the section that comes before it by default", () => {
    expect(parseArcHomeSettings({ order: ["sources", "warnings"], open: [], openInRightPane: false })).toEqual({
        order: ["warnings", "dependencies", "suggested", "priorities"],
        open: [],
        openInRightPane: false,
        notes: [],
    });
    expect(parseArcHomeSettings({ order: ["priorities", "dependencies"], open: [], openInRightPane: false })).toEqual({
        order: ["warnings", "priorities", "dependencies", "suggested"],
        open: [],
        openInRightPane: false,
        notes: [],
    });
});

test("parseArcHomeSettings refuses the wrong types", () => {
    expect(parseArcHomeSettings([])).toBeUndefined();
    expect(parseArcHomeSettings(null)).toBeUndefined();
    expect(parseArcHomeSettings({ order: "warnings", open: [] })).toBeUndefined();
    expect(parseArcHomeSettings({ order: [], open: "warnings" })).toBeUndefined();
    expect(parseArcHomeSettings({ order: [], open: [] })?.order).toHaveLength(4);
});

test("a notes field that is not a list reads as no notes", () => {
    expect(parseArcHomeSettings({ order: [], open: [], notes: "notes/1.md" })?.notes).toEqual([]);
});

test("damaged note entries are dropped and the rest keep their order", () => {
    const damaged = [null, "notes/x.md", { title: "No id" }, { id: 7, title: "Number id" }, note(1), { id: "notes/2.md" }];
    expect(parseArcHomeSettings({ order: [], open: [], notes: damaged })?.notes).toEqual([note(1), { id: "notes/2.md", title: "" }]);
});

test("a repeated note keeps its first place and first title", () => {
    const repeated = [note(1, "First"), note(2), note(1, "Second")];
    expect(parseArcHomeSettings({ order: [], open: [], notes: repeated })?.notes).toEqual([note(1, "First"), note(2)]);
});

test("the list stops at the note limit and drops the rest", () => {
    const many = Array.from({ length: NOTE_LIMIT + 1 }, (_, index) => note(index));
    const kept = parseArcHomeSettings({ order: [], open: [], notes: many })?.notes;
    expect(kept).toHaveLength(NOTE_LIMIT);
    expect(kept?.at(-1)).toEqual(note(NOTE_LIMIT - 1));
});

test("a title longer than 300 characters is cut to 300", () => {
    const title = "é".repeat(301);
    const kept = parseArcHomeSettings({ order: [], open: [], notes: [note(1, title)] })?.notes;
    expect(kept?.[0]?.title).toBe("é".repeat(300));
});

test("@core a saved note list reads back through the real store file in order, without its text", () => {
    const { path, value } = store();
    const notes = Array.from({ length: NOTE_LIMIT }, (_, index) => note(index, "t".repeat(300)));
    expect(value.save({ ...DEFAULT_ARC_HOME_SETTINGS, notes })).toBe(true);
    expect(new ArcHomeSettingsStore(path).read().notes).toEqual(notes);
});

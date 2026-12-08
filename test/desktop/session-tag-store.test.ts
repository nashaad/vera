import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTagStore, sessionTagsPath } from "../../clients/desktop/src/session-tag-store.ts";
import { isSingleEmoji, NO_SESSION_TAGS, parseSessionIcon, parseSessionTags, SESSION_GLYPH_COUNT, setTagColor, setTagIcon } from "../../clients/ui/src/protocol/session-tags.ts";

test("session tags parse per-entry values and reject structural damage", () => {
    expect(isSingleEmoji("🏴‍☠️")).toBe(true);
    expect(isSingleEmoji("🫫")).toBe(true);
    expect(isSingleEmoji("a")).toBe(false);
    expect(isSingleEmoji("🐦🐦")).toBe(false);
    expect(isSingleEmoji("🫫🫫")).toBe(false);
    const lastGlyph = { kind: "glyph", glyph: SESSION_GLYPH_COUNT - 1, color: "blue" } as const;
    expect(parseSessionIcon(lastGlyph)).toEqual(lastGlyph);
    expect(parseSessionIcon({ ...lastGlyph, glyph: SESSION_GLYPH_COUNT })).toBeUndefined();
    const parsed = parseSessionTags({ sessions: { crow: { color: "bad", icon: { kind: "emoji", emoji: "🐦" } }, sail: { color: "blue", icon: { kind: "emoji", emoji: "abc" } } }, recent: [] });
    expect(parsed?.sessions.crow).toEqual({ icon: { kind: "emoji", emoji: "🐦" } });
    expect(parsed?.sessions.sail).toEqual({ color: "blue" });
    expect(parseSessionTags({ sessions: { crow: 1 }, recent: [] })).toBeUndefined();
    expect(parseSessionTags({ sessions: {}, recent: "bad" })).toBeUndefined();
});

test("session tags cap oldest sets and recent icons", () => {
    let tags = NO_SESSION_TAGS;
    for (let i = 0; i < 501; i++) tags = setTagColor(tags, `crow-${i}`, "red");
    expect(tags.order).toHaveLength(500);
    expect(tags.sessions["crow-0"]).toBeUndefined();
    tags = setTagColor(tags, "crow-1", "blue");
    tags = setTagColor(tags, "crow-501", "red");
    expect(tags.sessions["crow-1"]?.color).toBe("blue");
    expect(tags.sessions["crow-2"]).toBeUndefined();
    for (let i = 0; i < 30; i++) tags = setTagIcon(tags, "crow-1", { kind: "glyph", glyph: i, color: "blue" });
    expect(tags.recent).toHaveLength(24);
    tags = setTagIcon(tags, "crow-1", undefined);
    expect(tags.recent).toHaveLength(24);
    tags = setTagColor(tags, "crow-1", undefined);
    expect(tags.sessions["crow-1"]).toBeUndefined();
});

test("session tag setters remove only the selected field", () => {
    const icon = { kind: "emoji" as const, emoji: "🦜" };
    const tagged = setTagIcon(setTagColor(NO_SESSION_TAGS, "crow", "red"), "crow", icon);
    const withoutColor = setTagColor(tagged, "crow", undefined);
    expect(withoutColor.sessions.crow).toEqual({ icon });
    expect(setTagColor(withoutColor, "crow", "blue").sessions.crow).toEqual({ color: "blue", icon });
    const withoutIcon = setTagIcon(tagged, "crow", undefined);
    expect(withoutIcon.sessions.crow).toEqual({ color: "red" });
    expect(withoutIcon.recent).toEqual([icon]);
    expect(setTagColor(withoutIcon, "crow", undefined).sessions.crow).toBeUndefined();
});

test("session tags persist and reject damaged or oversized files", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-session-tag-"));
    try {
        const path = sessionTagsPath(home);
        const store = new SessionTagStore(path);
        const first = setTagIcon(setTagColor(NO_SESSION_TAGS, "crow", "pink"), "crow", { kind: "emoji", emoji: "🫫" });
        const tags = setTagIcon(first, "sail", { kind: "glyph", glyph: SESSION_GLYPH_COUNT - 1, color: "blue" });
        expect(store.save(tags)).toBe(true);
        expect(new SessionTagStore(path).load()).toEqual(tags);
        writeFileSync(path, "bad json");
        expect(store.load()).toBeUndefined();
        expect(readFileSync(`${path}.bad`, "utf8")).toBe("bad json");
        writeFileSync(path, "x".repeat(500_000));
        expect(store.load()).toBeUndefined();
        expect(statSync(`${path}.bad`).size).toBe(500_000);
    } finally { rmSync(home, { recursive: true, force: true }); }
});

test("an icon saved for a project id reloads from the session tag store", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-project-icon-"));
    try {
        const path = sessionTagsPath(home);
        const icon = { kind: "glyph", glyph: 7, color: "purple" } as const;
        const tags = setTagIcon(NO_SESSION_TAGS, "proj_01j9z6v8m3", icon);
        const store = new SessionTagStore(path);
        expect(store.save(tags)).toBe(true);
        const loaded = new SessionTagStore(path).load();
        expect(loaded?.sessions["proj_01j9z6v8m3"]?.icon).toEqual(icon);
        expect(loaded?.recent).toEqual([icon]);
    } finally { rmSync(home, { recursive: true, force: true }); }
});

test("session tag store limits multibyte data by UTF-8 size", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-session-tag-bytes-"));
    try {
        const path = sessionTagsPath(home);
        const store = new SessionTagStore(path);
        const order = Array.from({ length: 500 }, (_, index) => `${index.toString().padStart(3, "0")}${"鸦".repeat(253)}`);
        const sessions = Object.fromEntries(order.map((id) => [id, { color: "red" }]));
        const tags = { sessions, order, recent: [] };
        const text = JSON.stringify(tags);
        expect(text.length).toBeLessThan(394_240);
        expect(Buffer.byteLength(text, "utf8")).toBeGreaterThan(394_240);
        expect(store.save(NO_SESSION_TAGS)).toBe(true);
        expect(store.save(tags)).toBe(false);
        expect(store.load()).toEqual(NO_SESSION_TAGS);
        writeFileSync(path, text);
        expect(store.load()).toBeUndefined();
        expect(readFileSync(`${path}.bad`, "utf8")).toBe(text);
    } finally { rmSync(home, { recursive: true, force: true }); }
});

test("session tag store fits 500 long identifiers and 24 recent icons", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-session-tag-cap-"));
    try {
        const path = sessionTagsPath(home);
        const store = new SessionTagStore(path);
        const emoji = "🦜" + "‍🦜".repeat(20);
        const order = Array.from({ length: 500 }, (_, index) => `${index.toString().padStart(3, "0")}${"c".repeat(253)}`);
        const sessions = Object.fromEntries(order.map((id) => [id, { color: "purple", icon: { kind: "emoji", emoji } }]));
        const recent = Array.from({ length: 24 }, (_, glyph) => ({ kind: "glyph", glyph, color: "blue" }));
        expect(store.save({ sessions, recent, order })).toBe(true);
        const loaded = store.load();
        expect(loaded?.order).toEqual(order);
        expect(loaded?.recent).toHaveLength(24);
        expect(loaded?.sessions[order[0]!]!.icon).toEqual({ kind: "emoji", emoji });
    } finally { rmSync(home, { recursive: true, force: true }); }
});

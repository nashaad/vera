import { expect, test } from "bun:test";
import { SESSION_GLYPH_COUNT } from "../../clients/ui/src/protocol/session-tags.ts";
import { SESSION_GLYPH_SHAPES } from "../../clients/ui/src/session/SessionIcon.tsx";
import { SESSION_GLYPH_NAMES, generatedSessionGlyph } from "../../clients/ui/src/session/session-glyphs.ts";
import palette from "../../clients/ui/src/theme/session-tag-palette.json";
import { themeFile } from "../../clients/ui/src/theme/apply.ts";

test("generated session glyphs are stable and span the palette and shapes", () => {
    expect(SESSION_GLYPH_NAMES).toEqual([
        "Crossing", "Sunrise", "Trellis", "Compass", "Lantern", "Pinwheel", "Beacon", "Mosaic",
        "Crown", "Sail", "Petal", "Kite", "Arcade", "Lattice", "Signal", "Diamond",
        "Cascade", "Cross", "Clover", "Spokes", "Bridge", "Pyramid", "Waves", "Portal",
        "Star", "Steps", "Window", "Ribbon", "Anchor", "Fan", "Blossom", "Mountain",
        "Tiles", "Hourglass", "Helix", "Chevron", "Cradle", "Sprout", "Prism", "Stripes",
        "Satellite", "Weave", "Flare", "Columns",
    ]);
    expect(SESSION_GLYPH_COUNT).toBe(44);
    expect(SESSION_GLYPH_SHAPES).toHaveLength(SESSION_GLYPH_COUNT);
    expect(new Set(SESSION_GLYPH_NAMES).size).toBe(44);
    const icons = Array.from({ length: 4096 }, (_, index) => generatedSessionGlyph(`crow-${index}`));
    expect(generatedSessionGlyph("crow-17")).toEqual(icons[17]!);
    expect(new Set(icons.map((icon) => icon.glyph)).size).toBe(44);
    expect(new Set(icons.map((icon) => icon.color)).size).toBe(8);
    expect(new Set(icons.map((icon) => `${icon.glyph}:${icon.color}`)).size).toBe(352);
});

test("session glyph primary paths contain no full-disc arc", () => {
    const discArc = /[aA]\s*7[,\s]+7[,\s]+0[,\s]+1[,\s]+[01](?:[,\s]|$)/;
    expect("M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1").toMatch(discArc);
    for (const [primary] of SESSION_GLYPH_SHAPES) expect(primary).not.toMatch(discArc);
});

function luminance(hex: string): number {
    const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
        .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(a: string, b: string): number {
    const first = luminance(a);
    const second = luminance(b);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test("session glyph tones contrast with the light and dark sidebar", () => {
    for (const scheme of ["dark", "light"] as const) {
        const theme = themeFile(scheme);
        expect(Object.keys(palette[scheme])).toHaveLength(8);
        for (const pair of Object.values(palette[scheme])) {
            expect(pair).toHaveLength(2);
            for (const surface of ["surface-sidebar", "surface-menu"] as const) {
                const background = theme.palette[theme.colors[surface]]!;
                for (const color of pair) expect(contrast(color, background)).toBeGreaterThanOrEqual(3);
            }
        }
    }
});

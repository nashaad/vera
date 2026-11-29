import { expect, test } from "bun:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { SESSION_GLYPH_COUNT } from "../../clients/ui/src/protocol/session-tags.ts";
import { GlyphIconView, SESSION_GLYPH_SHAPES } from "../../clients/ui/src/session/SessionIcon.tsx";
import { SESSION_GLYPH_NAMES, generatedSessionGlyph } from "../../clients/ui/src/session/session-glyphs.ts";
import palette from "../../clients/ui/src/theme/session-tag-palette.json";
import { applyTheme, themeFile } from "../../clients/ui/src/theme/apply.ts";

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
    expect(["crow-0", "crow-17", "captain-crow", "crow-scout"].map(generatedSessionGlyph)).toEqual([
        { kind: "glyph", glyph: 22, color: "red" },
        { kind: "glyph", glyph: 37, color: "pink" },
        { kind: "glyph", glyph: 13, color: "purple" },
        { kind: "glyph", glyph: 0, color: "gray" },
    ]);
    expect(new Set(icons.map((icon) => icon.glyph)).size).toBe(44);
    expect(new Set(icons.map((icon) => icon.color)).size).toBe(8);
    expect(new Set(icons.map((icon) => `${icon.glyph}:${icon.color}`)).size).toBe(352);
});

function hasRoundOutline(path: string): boolean {
    const arcs = [...path.matchAll(/[aA]\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+-?\d+(?:\.\d+)?[,\s]+([01])[,\s]+[01](?=[,\s-]|$)/g)]
        .filter((match) => Number(match[1]) >= 4 && Number(match[1]) === Number(match[2]));
    return arcs.some((match) => match[3] === "1")
        || arcs.some((arc, index) => arcs.some((other, otherIndex) => otherIndex > index && Number(arc[1]) === Number(other[1])));
}

test("session glyph paths contain no full disc or open circle outline", () => {
    expect(hasRoundOutline("M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1")).toBe(true);
    expect(hasRoundOutline("M5 3a6 6 0 1 0 6 0")).toBe(true);
    expect(hasRoundOutline("M8 2a6 6 0 0 1 0 12a6 6 0 0 1 0-12")).toBe(true);
    expect(hasRoundOutline("M1 11a7 7 0 0 1 14 0z")).toBe(false);
    for (const paths of SESSION_GLYPH_SHAPES) {
        expect(paths).toHaveLength(3);
        for (const path of paths) expect(hasRoundOutline(path)).toBe(false);
    }
});

test("crossing and trellis keep their bars", async () => {
    async function pixelsFor(index: number): Promise<Buffer> {
        const paths = SESSION_GLYPH_SHAPES[index]!;
        const colors = ["#777777", "#222222", "#eeeeee"];
        const layers = paths.map((path, layer) => `<path d="${path}" fill="${colors[layer]}"/>`).join("");
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">${layers}</svg>`;
        return sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
    }
    function pixel(pixels: Buffer, x: number, y: number): number[] {
        const offset = (y * 16 + x) * 4;
        return Array.from(pixels.subarray(offset, offset + 4));
    }

    const crossing = await pixelsFor(0);
    for (const [x, y] of [[3, 3], [12, 3], [8, 5], [8, 10]]) {
        expect(pixel(crossing, x!, y!)[3]).toBe(255);
    }
    for (const [x, y] of [[8, 3], [8, 8], [8, 13]]) {
        expect(pixel(crossing, x!, y!)[3]).toBe(0);
    }

    const trellis = await pixelsFor(2);
    for (const [x, y] of [[4, 5], [10, 5], [8, 7]]) {
        expect(pixel(trellis, x!, y!)).toEqual([34, 34, 34, 255]);
    }
    for (const [x, y] of [[8, 5], [8, 10]]) {
        expect(pixel(trellis, x!, y!)).toEqual([119, 119, 119, 255]);
    }
});

test("session glyph tone layers are visible at sidebar size", async () => {
    for (const scheme of ["dark", "light"] as const) {
        for (const tones of Object.values(palette[scheme])) {
            const colors = tones.map((hex) => [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)));
            for (const paths of SESSION_GLYPH_SHAPES) {
                const layers = paths.map((path, index) => `<path d="${path}" fill="${tones[index]}"/>`).join("");
                const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">${layers}</svg>`;
                const pixels = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
                const visible = [false, false, false];
                for (let index = 0; index < pixels.length; index += 4) {
                    if (pixels[index + 3] !== 255) continue;
                    const tone = colors.findIndex(([red, green, blue]) => red === pixels[index] && green === pixels[index + 1] && blue === pixels[index + 2]);
                    if (tone !== -1) visible[tone] = true;
                }
                expect(visible).toEqual([true, true, true]);
            }
        }
    }
});

test("one hundred session glyphs use independent flat tone layers", () => {
    const icons = Array.from({ length: 100 }, (_, index) => generatedSessionGlyph(`crow-${index}`));
    const markup = renderToStaticMarkup(createElement(Fragment, null,
        ...icons.map((icon, index) => createElement(GlyphIconView, { icon, key: index })),
    ));
    expect(markup.match(/<svg\b/g)).toHaveLength(100);
    expect(markup.match(/<path\b/g)).toHaveLength(300);
    expect(markup).not.toMatch(/<linearGradient|<radialGradient|\sid=|url\(#/);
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

function hsl(hex: string): { hue: number; saturation: number } {
    const [red, green, blue] = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255) as [number, number, number];
    const maximum = Math.max(red, green, blue);
    const minimum = Math.min(red, green, blue);
    const difference = maximum - minimum;
    if (difference === 0) return { hue: 0, saturation: 0 };
    const lightness = (maximum + minimum) / 2;
    const saturation = difference / (1 - Math.abs(2 * lightness - 1));
    const section = maximum === red ? (green - blue) / difference
        : maximum === green ? (blue - red) / difference + 2
        : (red - green) / difference + 4;
    return { hue: (section * 60 + 360) % 360, saturation };
}

test("session glyph tones are muted, single-hue and contrast with both surfaces", () => {
    for (const scheme of ["dark", "light"] as const) {
        const theme = themeFile(scheme);
        expect(Object.keys(palette[scheme])).toHaveLength(8);
        for (const tones of Object.values(palette[scheme])) {
            expect(tones).toHaveLength(3);
            const [base, shadow, highlight] = tones as [string, string, string];
            expect(luminance(shadow)).toBeLessThan(luminance(base));
            expect(luminance(base)).toBeLessThan(luminance(highlight));
            for (const color of tones) {
                const first = hsl(base);
                const next = hsl(color);
                expect(next.saturation).toBeLessThanOrEqual(0.36);
                const difference = Math.abs(first.hue - next.hue);
                expect(Math.min(difference, 360 - difference)).toBeLessThan(3);
                for (const surface of ["surface-sidebar", "surface-menu"] as const) {
                    const background = theme.palette[theme.colors[surface]]!;
                    expect(contrast(color, background)).toBeGreaterThanOrEqual(3);
                }
            }
        }
    }
});

test("session glyph palette preserves row tag colors", () => {
    for (const scheme of ["dark", "light"] as const) {
        const properties = new Map<string, string>();
        applyTheme(scheme, {
            setAttribute() {},
            style: { setProperty(name, value) { properties.set(name, value); } },
        });
        const expected = scheme === "dark"
            ? { orange: "#f3ab69", purple: "#c7a3ed", pink: "#f2a0c7" }
            : { orange: "#904009", purple: "#65348f", pink: "#8a265d" };
        for (const [color, value] of Object.entries(expected)) expect(properties.get(`--session-tag-${color}`)).toBe(value);
        for (const [color, tones] of Object.entries(palette[scheme])) {
            expect(properties.get(`--session-glyph-${color}-primary`)).toBe(tones[0]!);
            expect(properties.get(`--session-glyph-${color}-secondary`)).toBe(tones[1]!);
            expect(properties.get(`--session-glyph-${color}-highlight`)).toBe(tones[2]!);
        }
    }
});

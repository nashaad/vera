import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { BUILTIN_COLOR_SCHEME, BUILTIN_THEMES } from "../../clients/ui/src/theme/builtin.ts";
import { applyTheme } from "../../clients/ui/src/theme/apply.ts";
import palette from "../../clients/ui/src/theme/session-tag-palette.json";

const names = ["red", "orange", "yellow", "green", "blue", "purple", "pink", "gray"] as const;
const hueRanges = {
    red: [0, 20],
    orange: [32, 16],
    yellow: [60, 16],
    green: [130, 40],
    blue: [210, 25],
    purple: [265, 25],
    pink: [325, 20],
} as const;
const exceptions = {
    dark: new Set(["nc-navy", "norton-commander"]),
    light: new Set(["windows-31"]),
};

function rgb(hex: string): number[] {
    expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
    return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
}

function linear(value: number): number {
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
    const [r, g, b] = rgb(hex).map(linear) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(first: string, second: string): number {
    const a = luminance(first);
    const b = luminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function lab(hex: string): [number, number, number] {
    const [r, g, b] = rgb(hex).map(linear) as [number, number, number];
    const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
    const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
    const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
    const f = (value: number) => value > 216 / 24389 ? Math.cbrt(value) : value * 841 / 108 + 4 / 29;
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function deltaE(first: [number, number, number], second: [number, number, number]): number {
    const [l1, a1, b1] = first;
    const [l2, a2, b2] = second;
    const c = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
    const g = 0.5 * (1 - Math.sqrt(c ** 7 / (c ** 7 + 25 ** 7)));
    const aa1 = (1 + g) * a1;
    const aa2 = (1 + g) * a2;
    const c1 = Math.hypot(aa1, b1);
    const c2 = Math.hypot(aa2, b2);
    const degrees = (value: number) => value * 180 / Math.PI;
    const radians = (value: number) => value * Math.PI / 180;
    const h1 = (degrees(Math.atan2(b1, aa1)) + 360) % 360;
    const h2 = (degrees(Math.atan2(b2, aa2)) + 360) % 360;
    let dh = h2 - h1;
    if (c1 * c2 === 0) dh = 0;
    else if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
    const dl = l2 - l1;
    const dc = c2 - c1;
    const dH = 2 * Math.sqrt(c1 * c2) * Math.sin(radians(dh / 2));
    const lm = (l1 + l2) / 2;
    const cm = (c1 + c2) / 2;
    const hm = c1 * c2 === 0 ? h1 + h2 : Math.abs(h1 - h2) <= 180
        ? (h1 + h2) / 2 : (h1 + h2 + (h1 + h2 < 360 ? 360 : -360)) / 2;
    const t = 1 - 0.17 * Math.cos(radians(hm - 30)) + 0.24 * Math.cos(radians(2 * hm))
        + 0.32 * Math.cos(radians(3 * hm + 6)) - 0.2 * Math.cos(radians(4 * hm - 63));
    const sl = 1 + 0.015 * (lm - 50) ** 2 / Math.sqrt(20 + (lm - 50) ** 2);
    const sc = 1 + 0.045 * cm;
    const sh = 1 + 0.015 * cm * t;
    const rt = -2 * Math.sqrt(cm ** 7 / (cm ** 7 + 25 ** 7))
        * Math.sin(radians(60 * Math.exp(-(((hm - 275) / 25) ** 2))));
    return Math.sqrt((dl / sl) ** 2 + (dc / sc) ** 2 + (dH / sh) ** 2 + rt * dc / sc * dH / sh);
}

function saturation(hex: string): number {
    const values = rgb(hex);
    const max = Math.max(...values);
    const min = Math.min(...values);
    return max === min ? 0 : (max - min) / (1 - Math.abs(max + min - 1));
}

function hue(hex: string): number {
    const [red, green, blue] = rgb(hex) as [number, number, number];
    const max = Math.max(red, green, blue);
    const difference = max - Math.min(red, green, blue);
    if (difference === 0) return 0;
    const section = max === red ? (green - blue) / difference
        : max === green ? (blue - red) / difference + 2
        : (red - green) / difference + 4;
    return (section * 60 + 360) % 360;
}

test("session tag color math matches CIEDE2000 reference pairs", () => {
    expect(deltaE([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE([50, 3.1571, -77.2803], [50, 0, -82.7485])).toBeCloseTo(2.8615, 4);
});

test("session tag dots are fixed, distinct and contrast with built-in themes", () => {
    const css = readFileSync(new URL("../../clients/ui/src/styles/views.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/--session-tag-(?:red|orange|yellow|green|blue|purple|pink|gray)\s*:\s*var\(--vera-/);
    const checkedExceptions = new Set<string>();
    for (const scheme of ["dark", "light"] as const) {
        const dots = palette.dots[scheme] as Record<string, string>;
        expect(Object.keys(dots).sort()).toEqual([...names].sort());
        expect(saturation(dots.gray!)).toBeLessThanOrEqual(0.06);
        for (let i = 0; i < names.length; i++) {
            const color = dots[names[i]!]!;
            rgb(color);
            if (names[i] !== "gray") {
                expect(saturation(color)).toBeGreaterThanOrEqual(0.7);
                const [center, span] = hueRanges[names[i] as keyof typeof hueRanges];
                const distance = Math.abs((hue(color) - center + 540) % 360 - 180);
                expect(distance).toBeLessThanOrEqual(span);
            }
            for (let j = i + 1; j < names.length; j++) {
                expect(deltaE(lab(color), lab(dots[names[j]!]!))).toBeGreaterThanOrEqual(20);
            }
        }
        for (const [name, theme] of Object.entries(BUILTIN_THEMES)) {
            if (BUILTIN_COLOR_SCHEME[name as keyof typeof BUILTIN_COLOR_SCHEME] !== scheme) continue;
            const properties = new Map<string, string>();
            applyTheme(name as keyof typeof BUILTIN_THEMES, {
                setAttribute() {},
                style: { setProperty(key, value) { properties.set(key, value); } },
            });
            if (exceptions[scheme].has(name)) checkedExceptions.add(`${scheme}/${name}`);
            for (const color of names) {
                const dot = dots[color]!;
                expect(properties.get(`--session-tag-${color}`)).toBe(dot);
                expect(contrast(dot, theme.palette[theme.colors.surface]!)).toBeGreaterThanOrEqual(3);
                expect(contrast(dot, theme.palette[theme.colors["surface-sidebar"]]!)).toBeGreaterThanOrEqual(3);
                if (!exceptions[scheme].has(name)) {
                    expect(contrast(dot, theme.palette[theme.colors["surface-selected"]]!)).toBeGreaterThanOrEqual(3);
                }
            }
        }
    }
    expect([...checkedExceptions].sort()).toEqual(["dark/nc-navy", "dark/norton-commander", "light/windows-31"]);
});

test("session glyph base colors are perceptually distinct", () => {
    for (const scheme of ["dark", "light"] as const) {
        expect(saturation(palette[scheme].gray[0]!)).toBeLessThanOrEqual(0.06);
        for (let i = 0; i < names.length; i++) {
            for (let j = i + 1; j < names.length; j++) {
                expect(deltaE(lab(palette[scheme][names[i]!]![0]!), lab(palette[scheme][names[j]!]![0]!))).toBeGreaterThanOrEqual(12);
            }
        }
    }
});

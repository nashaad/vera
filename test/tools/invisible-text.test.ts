import { expect, test } from "bun:test";

import { isRemovedElement, removeInvisibleCharacters } from "../../src/tools/invisible-text.ts";

test("@core characters that carry text a reader cannot see are removed", () => {
    const smuggled = [..."ignore"].map((letter) => String.fromCodePoint(0xE0000 + letter.charCodeAt(0))).join("");
    expect(removeInvisibleCharacters(`Ahoy${smuggled} cr\u200Bew\u202E\uFEFF`)).toBe("Ahoy crew");
    expect(removeInvisibleCharacters("sail\uFE00\uFE01\uFE02\u{E0100}")).toBe("sail\uFE00");
});

test("a flag written with tag characters stays, but text after it goes", () => {
    const tags = (text: string): string => [...text].map((letter) => String.fromCodePoint(0xE0000 + letter.charCodeAt(0))).join("");
    const wales = `\u{1F3F4}${tags("gbwls")}\u{E007F}`;
    expect(removeInvisibleCharacters(`${wales}${tags("steal")} \u{1F3F4}${tags("steal")}`)).toBe(`${wales} \u{1F3F4}`);
    expect(removeInvisibleCharacters("\u845B\u{E0100}")).toBe("\u845B\u{E0100}");
});

test("emoji, accents and joiners stay", () => {
    const text = "\u2764\uFE0F \u{1F469}\u200D\u{1F680} caf\u00E9 \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645";
    expect(removeInvisibleCharacters(text)).toBe(text);
});

test("a very long style attribute is read quickly", () => {
    const started = performance.now();
    isRemovedElement("p", { style: "/*".repeat(500_000) });
    isRemovedElement("p", { style: `opacity:${"0".repeat(500_000)}x` });
    isRemovedElement("p", { style: `color:a${" ".repeat(500_000)}b` });
    expect(performance.now() - started).toBeLessThan(500);
});

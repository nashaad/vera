import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { installDOM } from "../../packages/notes/test/dom.ts";
import dark from "../../clients/ui/src/theme/themes/dark.json";
import light from "../../clients/ui/src/theme/themes/light.json";

const names = ["comment", "string", "number", "keyword", "function", "type", "property", "tag"] as const;

for (const theme of [dark, light]) {
    test(`@core annex ${theme.name} syntax colors mirror resolved desktop palette`, () => {
        const css = readFileSync(new URL("../../clients/annex/styles.css", import.meta.url), "utf8");
        const restore = installDOM();
        try {
            const style = document.createElement("style");
            style.textContent = css;
            document.head.append(style);
            const rules = Array.from(style.sheet!.cssRules);
            const root = theme.name === "dark"
                ? rules.find(rule => "selectorText" in rule && (rule as CSSStyleRule).selectorText === ":root") as CSSStyleRule
                : Array.from((rules.find(rule => "conditionText" in rule && (rule as CSSMediaRule).conditionText === "(prefers-color-scheme: light)") as CSSMediaRule).cssRules)
                    .find(rule => "selectorText" in rule && (rule as CSSStyleRule).selectorText === ":root") as CSSStyleRule;
            expect(root).toBeDefined();
            for (const name of names) {
                const paletteKey = theme.colors[`syntax-${name}`] as keyof typeof theme.palette;
                expect(root.style.getPropertyValue(`--vera-syntax-${name}`).trim()).toBe(theme.palette[paletteKey]);
            }
        } finally {
            restore();
        }
    });
}

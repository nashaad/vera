import { expect, test } from "bun:test";
import { discoverThemeVars } from "../../clients/ui/src/views/discoverTheme.ts";

test("the page receives the app's theme tokens", () => {
    const values: Record<string, string> = {
        "--vera-surface": "#111111",
        "--vera-surface-raised": "#222222",
        "--vera-text": "#eeeeee",
        "--vera-accent": " #c9bcf7 ",
        "--vera-success": "#88cc88",
    };
    expect(discoverThemeVars((variable) => values[variable] ?? "", "dark")).toEqual({
        bg: "#111111",
        surface: "#222222",
        text: "#eeeeee",
        accent: "#c9bcf7",
        success: "#88cc88",
        scheme: "dark",
    });
    expect(discoverThemeVars(() => "", "light")).toEqual({ scheme: "light" });
});

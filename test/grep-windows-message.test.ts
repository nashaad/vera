import { expect, test } from "bun:test";
import { ripgrepNotFoundMessage } from "../src/tools/grep.ts";

test("ripgrep installation advice matches the platform", () => {
    const original = "ripgrep (rg) is required for the grep tool but was not found on PATH. Install it (e.g. `brew install ripgrep`, `apt install ripgrep`) and try again.";
    expect(ripgrepNotFoundMessage("darwin")).toBe(original);
    expect(ripgrepNotFoundMessage("linux")).toBe(original);
    expect(ripgrepNotFoundMessage("win32")).toBe("ripgrep (rg) is required for the grep tool but was not found on PATH. Install it (e.g. `winget install BurntSushi.ripgrep.MSVC`) and try again.");
});

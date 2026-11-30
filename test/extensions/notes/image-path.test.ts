import { expect, test } from "bun:test";
import { resolveImagePath, sourcePathValid } from "../../../extensions/notes/image-path.ts";

test("resolves image references inside the selected root", () => {
    expect(resolveImagePath("notes/crow.md", "../assets/crow%20map.png?size=2#top")).toBe("assets/crow map.png");
    expect(resolveImagePath("crow.md", "./crow.png")).toBe("crow.png");
    expect(() => resolveImagePath("crow.md", "../crow.png")).toThrow();
    expect(() => resolveImagePath("notes/crow.md", "%2e%2e/%2e%2e/crow.png")).toThrow();
    expect(() => resolveImagePath("crow.md", "https://example.com/crow.png")).toThrow();
    expect(sourcePathValid("notes/crow.md")).toBe(true);
    expect(sourcePathValid("../crow.md")).toBe(false);
});

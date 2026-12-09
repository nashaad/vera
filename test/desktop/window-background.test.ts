import { expect, test } from "bun:test";

import { applyWindowBackground, parseWindowBackground, windowBackdrop } from "../../clients/desktop/src/window-background.ts";

test("@core the window background accepts hex and functional colors as opaque hex", () => {
    expect(parseWindowBackground("#131313")).toBe("#131313");
    expect(parseWindowBackground("  #FFAA00 ")).toBe("#ffaa00");
    expect(parseWindowBackground("#fa0")).toBe("#ffaa00");
    expect(parseWindowBackground("#11223344")).toBe("#112233");
    expect(parseWindowBackground("#1234")).toBe("#112233");
    expect(parseWindowBackground("rgb(19, 19, 19)")).toBe("#131313");
    expect(parseWindowBackground("rgb(255 0 128)")).toBe("#ff0080");
    expect(parseWindowBackground("rgba(0, 0, 0, 0.5)")).toBe("#000000");
});

test("@core the window background rejects anything that is not a plain color", () => {
    const rejected: readonly unknown[] = [
        undefined,
        null,
        42,
        {},
        "",
        "   ",
        "red",
        "#12",
        "#12345",
        "#1234567",
        "#ggg",
        "rgb(256, 0, 0)",
        "rgb(1, 2)",
        "rgb(1, 2, 3",
        "var(--vera-surface)",
        "url(file:///etc/passwd)",
        "#131313; color: red",
        `#${"1".repeat(200)}`,
    ];
    for (const value of rejected) expect(parseWindowBackground(value)).toBeUndefined();
});

test("@core window translucency is available on macOS and Windows 11 22H2 or newer", () => {
    expect(windowBackdrop("darwin", "26.1.0")).toBe("transparent");
    expect(windowBackdrop("win32", "10.0.22621")).toBe("acrylic");
    expect(windowBackdrop("win32", "10.0.22620")).toBeUndefined();
    expect(windowBackdrop("win32", "unknown")).toBeUndefined();
    expect(windowBackdrop("linux", "6.12.0")).toBeUndefined();
});

test("@core native backdrop follows the switch and the latest opaque theme color", () => {
    const calls: unknown[] = [];
    const window = {
        setBackgroundColor: (color: string) => void calls.push(color),
        setBackgroundMaterial: (material: string) => void calls.push(material),
    };

    applyWindowBackground(window, "transparent", "#131313", false);
    applyWindowBackground(window, "transparent", "#131313", true);
    applyWindowBackground(window, "transparent", "#ededed", true);
    applyWindowBackground(window, "transparent", "#ededed", false);
    expect(calls).toEqual(["#131313", "#00000000", "#00000000", "#ededed"]);

    calls.length = 0;
    applyWindowBackground(window, "acrylic", "#131313", true);
    applyWindowBackground(window, "acrylic", "invalid", false);
    applyWindowBackground(window, "acrylic", "#ededed", false);
    applyWindowBackground(window, undefined, "#131313", true);
    expect(calls).toEqual(["acrylic", "#00000000", "auto", "#ededed", "#131313"]);
});

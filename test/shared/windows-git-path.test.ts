import { expect, test } from "bun:test";
import { validGitPath } from "../../clients/shared/git-wire.ts";

test("Windows git paths stay inside the repository", () => {
    for (const path of ["..\\outside", "folder\\..\\outside", "C:\\outside", "C:outside", "\\\\server\\share", "\\outside"]) {
        expect(validGitPath(path, "win32")).toBe(false);
    }
    expect(validGitPath("folder\\map.txt", "win32")).toBe(true);
    expect(validGitPath("folder/map.txt", "win32")).toBe(true);
    for (const platform of ["darwin", "linux"] as const) {
        expect(validGitPath("..\\outside", platform)).toBe(true);
        expect(validGitPath("../outside", platform)).toBe(false);
    }
});

test("git path validation uses the renderer platform", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    try {
        Object.defineProperty(globalThis, "window", { configurable: true, value: { veraDesktop: { platform: "win32" } } });
        expect(validGitPath("C:\\outside")).toBe(false);
        expect(validGitPath("folder\\..\\outside")).toBe(false);
    } finally {
        if (original) Object.defineProperty(globalThis, "window", original);
        else Reflect.deleteProperty(globalThis, "window");
    }
});

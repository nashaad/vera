import { describe, expect, test } from "bun:test";
import { windowsAbsolutePath, windowsPathName, windowsPathUnder, windowsPastedPaths } from "./windows-paths.ts";
import { fileTabLabels } from "../views/file-tabs.ts";
import { pagePathOfKind } from "../pagepane/kinds.ts";
import { changesSourcePath, changesTreePath, compareTreePaths, splitChangePath } from "./gitChanges.ts";
import type { GitChangedFile } from "../../../shared/git-wire.ts";
import { baseName, pastedFilePaths, pastedImagePaths } from "../composer/images.ts";
import { fileFolder } from "./changes.ts";

describe("Windows UI paths", () => {
    test("recognizes drive and network paths only on Windows", () => {
        for (const path of ["C:\\crow\\map.png", "C:/crow/map.png", "\\\\server\\share\\map.png"]) {
            expect(windowsAbsolutePath(path, "win32")).toBe(true);
            expect(windowsAbsolutePath(path, "darwin")).toBe(false);
            expect(windowsAbsolutePath(path, "linux")).toBe(false);
        }
    });
    test("uses Windows separators for names and root comparison", () => {
        expect(windowsPathName("C:\\crow\\map.png", "win32")).toBe("map.png");
        expect(windowsPathName("C:\\crow\\map.png", "darwin")).toBeUndefined();
        expect(windowsPathName("C:\\crow\\map.png", "linux")).toBeUndefined();
        expect(windowsPathUnder("C:\\Crow", "c:/crow/maps/map.png")).toBe("maps/map.png");
        expect(windowsPathUnder("\\\\server\\share", "\\\\server\\share\\map.png")).toBe("map.png");
        expect(windowsPathUnder("C:\\crow", "C:\\crowbar\\map.png")).toBe("C:\\crowbar\\map.png");
        expect(windowsPathUnder("C:\\", "C:\\map.png")).toBe("map.png");
        expect(windowsPathUnder("C:\\crow", "C:\\crow\\")).toBe("C:\\crow\\");
    });
    test("tab labels distinguish Windows paths and preserve slash paths", () => {
        expect(fileTabLabels(["C:\\crow\\map.md", "C:\\rook\\map.md"])).toEqual([
            { path: "C:\\crow\\map.md", label: "crow/map.md" },
            { path: "C:\\rook\\map.md", label: "rook/map.md" },
        ]);
        expect(fileTabLabels(["/crow/map.md", "/rook/map.md"]).map((entry) => entry.label)).toEqual(["crow/map.md", "rook/map.md"]);
    });
    test("page kinds continue to accept page server paths, not disk paths", () => {
        expect(pagePathOfKind("page:/artifacts")).toBe("/artifacts");
        expect(pagePathOfKind("page:C:\\crow\\map.md")).toBeUndefined();
    });
    test("composer and changed-file callers use their platform", () => {
        expect(baseName("C:\\crow\\map.png", "win32")).toBe("map.png");
        expect(pastedImagePaths('"C:\\crow maps\\one.png"', "win32")).toEqual(["C:\\crow maps\\one.png"]);
        expect(pastedImagePaths('"C:\\crow maps\\one.png" "C:\\crow\\note.txt"', "win32")).toEqual([]);
        expect(pastedFilePaths('"C:\\crow maps\\one.png"', "win32")).toEqual(["C:\\crow maps\\one.png"]);
        expect(fileFolder("C:\\Crow\\maps\\map.png", "c:/crow", "win32")).toBe("maps");
        for (const platform of ["darwin", "linux"]) {
            expect(baseName("C:\\crow\\map.png", platform)).toBe("C:\\crow\\map.png");
            expect(pastedImagePaths("/crow/map.png", platform)).toEqual(["/crow/map.png"]);
            expect(pastedFilePaths("/crow/map.txt", platform)).toEqual(["/crow/map.txt"]);
            expect(fileFolder("/crow/maps/map.png", "/crow", platform)).toBe("maps");
        }
    });
    test("changes tree maps Windows paths back for selection and folder actions", () => {
        const files = [{ path: "crow\\maps\\treasure.md" }] as GitChangedFile[];
        expect(changesTreePath(files[0]!.path, "win32")).toBe("crow/maps/treasure.md");
        expect(changesSourcePath("crow/maps/treasure.md", files, "win32")).toBe(files[0]!.path);
        expect(changesSourcePath("crow/maps/", files, "win32")).toBe("crow\\maps\\");
        expect(splitChangePath(files[0]!.path, "win32")).toEqual({ folder: "crow\\maps\\", name: "treasure.md" });
        expect(compareTreePaths("crow\\maps\\treasure.md", "crow\\z.md", "win32")).toBeLessThan(0);
        for (const platform of ["darwin", "linux"]) {
            expect(changesTreePath(files[0]!.path, platform)).toBe(files[0]!.path);
            expect(changesSourcePath("crow/maps/treasure.md", files, platform)).toBe("crow/maps/treasure.md");
            expect(splitChangePath(files[0]!.path, platform)).toEqual({ folder: "", name: files[0]!.path });
        }
    });
    test("pastes quoted Windows paths without consuming separators", () => {
        expect(windowsPastedPaths('"C:\\crow maps\\one.png" "\\\\server\\share\\two.png"')).toEqual([
            "C:\\crow maps\\one.png", "\\\\server\\share\\two.png",
        ]);
        expect(windowsPastedPaths("C:\\crow maps\\one.png")).toEqual(["C:\\crow maps\\one.png"]);
        expect(windowsPastedPaths('"C:\\crow')).toEqual([]);
    });
});

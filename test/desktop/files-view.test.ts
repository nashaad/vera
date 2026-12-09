import { expect, test } from "bun:test";

import {
    byteSize,
    childPath,
    pathUnder,
    previewFolderFor,
} from "../../clients/ui/src/views/files.ts";

test("@core a file's path is shown below the session folder", () => {
    expect(childPath("/nest", "hold")).toBe("/nest/hold");
    expect(childPath("/", "nest")).toBe("/nest");
    expect(childPath("C:\\nest", "hold")).toBe("C:\\nest\\hold");
    expect(pathUnder("/nest", "/nest/hold/doubloon.txt")).toBe("hold/doubloon.txt");
    expect(pathUnder("/nest/", "/nest/egg.txt")).toBe("egg.txt");
    expect(pathUnder("/nest", "/nestling/egg.txt")).toBe("/nestling/egg.txt");
    expect(pathUnder("C:\\nest", "C:\\nest\\egg.txt")).toBe("egg.txt");
});

test("sizes read in bytes, kilobytes or megabytes", () => {
    expect(byteSize(12)).toBe("12 B");
    expect(byteSize(256 * 1024)).toBe("256 KB");
    expect(byteSize(1_300_000)).toBe("1.2 MB");
});

test("@core a file outside the view folder waits for project roots before it is read", () => {
    const web = { name: "web", path: "/crow/web", kind: "folder" as const };
    const files = { name: "files", path: "/crow/files", kind: "files" as const };
    const inside = { opened: "/crow/web/plan.md", folder: web.path, roots: [web, files], rootsLoaded: true };
    const outside = { opened: "/crow/files/notes.md", folder: web.path, roots: [web, files], rootsLoaded: true };
    expect(previewFolderFor({ ...inside, rootsLoaded: false })).toBe(web.path);
    expect(previewFolderFor({ ...outside, rootsLoaded: false })).toBeUndefined();
    expect(previewFolderFor(outside)).toBe(files.path);
    expect(previewFolderFor({ ...outside, rootsLoaded: true, roots: [] })).toBe(web.path);
    expect(previewFolderFor({ opened: undefined, folder: web.path, roots: [], rootsLoaded: false })).toBe(web.path);
});

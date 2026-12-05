import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const browser = resolve(import.meta.dir, "../../../extensions/notes/browser");

test("@core Notes browser code uses the shipped markdown editor", () => {
    const constructing = readdirSync(browser, { recursive: true, encoding: "utf8" })
        .filter(name => /\.(?:ts|tsx|js)$/.test(name))
        .filter(name => /\bnew\s+EditorView\s*\(|\bEditorView\.create\s*\(/.test(readFileSync(join(browser, name), "utf8")));
    expect(constructing).toEqual([]);
    const preview = readFileSync(resolve(import.meta.dir, "../../../dev/notes-preview/ui.tsx"), "utf8");
    expect(preview).toContain('from "@corvines/markdown-editor/react"');
});

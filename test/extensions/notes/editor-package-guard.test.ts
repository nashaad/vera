import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const browser = resolve(import.meta.dir, "../../../extensions/notes/browser");

function sources(): Array<{ name: string; text: string }> {
    return readdirSync(browser, { recursive: true, encoding: "utf8" })
        .filter(name => /\.(?:ts|tsx|js)$/.test(name))
        .map(name => ({ name, text: readFileSync(join(browser, name), "utf8") }));
}

test("@core Notes browser code mounts the markdown editor package", () => {
    const files = sources();
    const constructing = files
        .filter(file => /\bnew\s+EditorView\s*\(|\bEditorView\.create\s*\(/.test(file.text))
        .map(file => file.name);
    expect(constructing).toEqual([]);
    const importing = files.filter(file => /from\s+["']@corvines\/markdown-editor(?:\/[\w-]+)?["']/.test(file.text));
    expect(importing.map(file => file.name)).toContain("editor-buffer.ts");
});

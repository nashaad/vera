import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
    collectTuiMarkdownReferences,
    readTuiMarkdownFile,
    readTuiSourceFile,
    isTuiLocalFile,
    resolveTuiLocalFilePath,
    TUI_MARKDOWN_FILE_LIMIT,
    TUI_MARKDOWN_REFERENCE_LIMIT,
    TUI_MARKDOWN_SCAN_LIMIT,
} from "../../clients/tui/right-pane-documents.ts";

test("document helper covers references, bounds and local reads", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-documents-"));
    try {
        const absolute = join(dir, "captain log.md");
        await writeFile(absolute, "Crow's log\n");
        const url = pathToFileURL(absolute).href;
        expect(collectTuiMarkdownReferences(`Read [log](<${absolute}>) and ${url}, \`notes/map.md\` and notes/map.md, ./deck.MD and "captain log.md"`, dir))
            .toEqual([absolute, join(dir, "notes/map.md"), join(dir, "deck.MD")]);
        expect(collectTuiMarkdownReferences("https://example.com/remote.md ftp://host/file.md //server/share.md mailto:crew.md ![picture](image.md) readme.md.bak", dir))
            .toEqual([]);
        expect(collectTuiMarkdownReferences(Array.from({ length: TUI_MARKDOWN_REFERENCE_LIMIT + 5 }, (_, i) => `file${i}.md`).join(" "), dir)).toHaveLength(TUI_MARKDOWN_REFERENCE_LIMIT);
        expect(collectTuiMarkdownReferences(" ".repeat(TUI_MARKDOWN_SCAN_LIMIT) + "late.md", dir)).toEqual([]);
        expect(await readTuiMarkdownFile("captain log.md", dir)).toBe("Crow's log\n");
        expect(await readTuiMarkdownFile(url, dir)).toBe("Crow's log\n");
        await expect(readTuiMarkdownFile("missing.md", dir)).rejects.toThrow("Check that it exists and is readable");
        await expect(readTuiMarkdownFile("other.txt", dir)).rejects.toThrow("Choose a local .md file");
        await expect(readTuiMarkdownFile("https://example.com/a.md", dir)).rejects.toThrow("Choose a local .md file");
        await mkdir(join(dir, "folder.md"));
        await expect(readTuiMarkdownFile("folder.md", dir)).rejects.toThrow("regular Markdown file");
        await writeFile(join(dir, "large.md"), Buffer.alloc(TUI_MARKDOWN_FILE_LIMIT + 1));
        await expect(readTuiMarkdownFile("large.md", dir)).rejects.toThrow("exceeds");
        await writeFile(join(dir, "exact.md"), Buffer.alloc(TUI_MARKDOWN_FILE_LIMIT, 65));
        expect((await readTuiMarkdownFile("exact.md", dir)).length).toBe(TUI_MARKDOWN_FILE_LIMIT);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("source helper reads bounded local UTF-8 files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-source-"));
    try {
        const path = join(dir, "crow.ts");
        await writeFile(path, "const bird = 'crow';\n");
        expect(resolveTuiLocalFilePath(pathToFileURL(path).href, dir)).toBe(path);
        expect(await readTuiSourceFile("crow.ts", dir)).toBe("const bird = 'crow';\n");
        await expect(readTuiSourceFile("https://example.com/crow.ts", dir)).rejects.toThrow("Choose a local file");
        await mkdir(join(dir, "folder.ts"));
        await expect(readTuiSourceFile("folder.ts", dir)).rejects.toThrow("regular Source file");
        await writeFile(join(dir, "binary.ts"), Buffer.from([65, 0, 66]));
        await expect(readTuiSourceFile("binary.ts", dir)).rejects.toThrow("UTF-8 text file");
        await writeFile(join(dir, "invalid.ts"), Buffer.from([0xff]));
        await expect(readTuiSourceFile("invalid.ts", dir)).rejects.toThrow("UTF-8 text file");
        await writeFile(join(dir, "large.ts"), Buffer.alloc(TUI_MARKDOWN_FILE_LIMIT + 1, 65));
        await expect(readTuiSourceFile("large.ts", dir)).rejects.toThrow("exceeds");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("local file check accepts only existing regular files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-local-file-"));
    try {
        await writeFile(join(dir, "deck.ts"), "export const deck = true;\n");
        await mkdir(join(dir, "crow.d"));
        expect(await isTuiLocalFile("deck.ts", dir)).toBe(true);
        expect(await isTuiLocalFile("missing.ts", dir)).toBe(false);
        expect(await isTuiLocalFile("crow.d", dir)).toBe(false);
        expect(await isTuiLocalFile("", dir)).toBe(false);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

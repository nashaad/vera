import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    linkSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readEditableFile, saveEditableFile } from "../../clients/desktop/src/file-edit.ts";
import { MAX_FILE_EDIT_BYTES } from "../../clients/ui/src/protocol/bridge.ts";

const roots: string[] = [];

function workspace(): string {
    const root = mkdtempSync(join(tmpdir(), "vera-file-edit-"));
    roots.push(root);
    return root;
}

afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function revisionOf(read: Awaited<ReturnType<typeof readEditableFile>>): string {
    if (!read.ok) throw new Error(read.reason);
    return read.revision;
}

test("@core a save keeps the BOM, CRLF and the missing final newline", async () => {
    const root = workspace();
    const path = join(root, "notes.txt");
    const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("one\r\ntwo", "utf8")]);
    writeFileSync(path, original);
    const read = await readEditableFile(root, path);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read).toMatchObject({ text: "one\ntwo", bom: true, eol: "\r\n", lines: 2 });
    const saved = await saveEditableFile(root, path, read.revision, "one\ntwo\nthree");
    expect(saved.ok).toBe(true);
    expect(readFileSync(path).equals(Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from("one\r\ntwo\r\nthree", "utf8"),
    ]))).toBe(true);
});

test("@core an unchanged draft writes nothing", async () => {
    const root = workspace();
    const path = join(root, "same.txt");
    const bytes = Buffer.from("no trailing newline", "utf8");
    writeFileSync(path, bytes);
    const read = await readEditableFile(root, path);
    const before = statSync(path);
    const saved = await saveEditableFile(root, path, revisionOf(read), "no trailing newline");
    expect(saved).toMatchObject({ ok: true, size: bytes.length, lines: 1 });
    expect(statSync(path).ino).toBe(before.ino);
    expect(readFileSync(path).equals(bytes)).toBe(true);
});

test("@core a byte-identical replacement makes an open revision stale", async () => {
    const root = workspace();
    const path = join(root, "file.txt");
    writeFileSync(path, "same bytes");
    const read = await readEditableFile(root, path);
    const replacement = join(root, "replacement");
    writeFileSync(replacement, "same bytes");
    renameSync(replacement, path);
    const saved = await saveEditableFile(root, path, revisionOf(read), "new text");
    expect(saved).toMatchObject({ ok: false, kind: "conflict" });
    expect(readFileSync(path, "utf8")).toBe("same bytes");
});

test("@core saves through two spellings of one target serialize", async () => {
    const root = workspace();
    const path = join(root, "file.txt");
    const alias = `${root}//file.txt`;
    for (let attempt = 0; attempt < 8; attempt++) {
        writeFileSync(path, "base");
        const read = await readEditableFile(root, path);
        const revision = revisionOf(read);
        const results = await Promise.all([
            saveEditableFile(root, path, revision, "first"),
            saveEditableFile(root, alias, revision, "second"),
        ]);
        expect(results.filter((result) => result.ok)).toHaveLength(1);
        expect(results.filter((result) => !result.ok && result.kind === "conflict")).toHaveLength(1);
        expect(["first", "second"]).toContain(readFileSync(path, "utf8"));
    }
});

test("a save keeps the file mode despite the umask", async () => {
    const root = workspace();
    const path = join(root, "script.sh");
    writeFileSync(path, "echo one\n");
    chmodSync(path, 0o777);
    const read = await readEditableFile(root, path);
    const saved = await saveEditableFile(root, path, revisionOf(read), "echo two\n");
    expect(saved.ok).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o777);
});

test("a successful save leaves no staging file behind", async () => {
    const root = workspace();
    const path = join(root, "file.txt");
    writeFileSync(path, "one");
    const read = await readEditableFile(root, path);
    expect((await saveEditableFile(root, path, revisionOf(read), "two")).ok).toBe(true);
    expect(readdirSync(root).filter((name) => name.includes(".vera-save-"))).toEqual([]);
});

test("refuses a target outside the workspace", async () => {
    const root = workspace();
    const outside = workspace();
    const path = join(outside, "secret.txt");
    writeFileSync(path, "secret");
    expect(await readEditableFile(root, path)).toEqual({
        ok: false,
        reason: "This file is outside this session's workspace.",
    });
});

test("refuses a symlink and a hard-linked file", async () => {
    const root = workspace();
    const target = join(root, "target.txt");
    writeFileSync(target, "text");
    const link = join(root, "link.txt");
    symlinkSync(target, link);
    const linked = await readEditableFile(root, link);
    expect(linked.ok).toBe(false);
    if (!linked.ok) expect(linked.reason).toContain("link");

    const second = join(root, "second.txt");
    linkSync(target, second);
    const hard = await readEditableFile(root, target);
    expect(hard.ok).toBe(false);
    if (!hard.ok) expect(hard.reason).toContain("more than one link");
});

test("a FIFO is refused without waiting for a writer", async () => {
    if (process.platform === "win32") return;
    const root = workspace();
    const fifo = join(root, "pipe");
    execFileSync("mkfifo", [fifo]);
    const started = Date.now();
    const read = await readEditableFile(root, fifo);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toBe("This is not a regular file.");
});

test("refuses files above the byte and line caps", async () => {
    const root = workspace();
    const large = join(root, "large.txt");
    writeFileSync(large, Buffer.alloc(MAX_FILE_EDIT_BYTES + 1, 0x61));
    const tooLarge = await readEditableFile(root, large);
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.reason).toBe("This file is too large to edit.");

    const many = join(root, "many.txt");
    writeFileSync(many, Array.from({ length: 6_001 }, (_, index) => `line ${index}`).join("\n"));
    const tooMany = await readEditableFile(root, many);
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.reason).toContain("6,000");
});

test("a draft over the line cap is refused and the file is untouched", async () => {
    const root = workspace();
    const path = join(root, "file.txt");
    writeFileSync(path, "one");
    const read = await readEditableFile(root, path);
    const draft = Array.from({ length: 6_001 }, (_, index) => `line ${index}`).join("\n");
    const saved = await saveEditableFile(root, path, revisionOf(read), draft);
    expect(saved).toMatchObject({ ok: false, kind: "error" });
    expect(readFileSync(path, "utf8")).toBe("one");
});

test("rejects a revision that is not one this module issued", async () => {
    const root = workspace();
    const path = join(root, "file.txt");
    writeFileSync(path, "one");
    expect(await saveEditableFile(root, path, "not-a-revision", "two")).toMatchObject({
        ok: false,
        kind: "error",
    });
});

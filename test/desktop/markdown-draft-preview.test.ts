import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readFilePreview } from "../../clients/desktop/src/file-preview.ts";
import { MAX_FILE_PREVIEW_BYTES } from "../../clients/ui/src/protocol/bridge.ts";
import { markdownDraftPreview } from "../../clients/ui/src/views/markdown-draft-preview.ts";

test("@core a Markdown draft follows the bounded reader at byte and line boundaries", async () => {
    const cap = MAX_FILE_PREVIEW_BYTES;
    const samples = [
        "# a small draft\n🦜",
        "a".repeat(cap),
        `${"a".repeat(cap - 1)}é beyond`,
        `${"a".repeat(cap - 2)}€ beyond`,
        `${"a".repeat(cap - 3)}🦜 beyond`,
        `# Heading\n${"a".repeat(cap)}\nnot included`,
        `${"🦜".repeat(cap / 4)}tail`,
    ];
    const folder = await mkdtemp(join(tmpdir(), "vera-md-bound-"));
    const path = join(folder, "draft.md");
    try {
        for (const text of samples) {
            await writeFile(path, text);
            const preview = markdownDraftPreview(text, Buffer.byteLength(text, "utf8"));
            expect(preview).toEqual(await readFilePreview(path));
            if (preview.ok) expect(Buffer.byteLength(preview.text, "utf8")).toBeLessThanOrEqual(cap);
        }
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

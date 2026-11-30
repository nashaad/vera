import { expect, test } from "bun:test";
import { ExportSnapshots } from "../../../extensions/notes/export-snapshots.ts";
import { parseUploadManifest } from "../../../extensions/notes/upload-manifest.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";

test("image upload and export refusals retain messages and statuses", () => {
    const manifest = { name: "note.md", sourcePath: "note.md", textSize: 0, images: [] };
    const check = (action: () => unknown, message: string, status: 400 | 404 | 409 | 413) => {
        try {
            action();
            throw new Error("expected refusal");
        } catch (error) {
            expect(error).toBeInstanceOf(NotesRefusal);
            expect((error as NotesRefusal).message).toBe(message);
            expect((error as NotesRefusal).status).toBe(status);
        }
    };
    check(() => parseUploadManifest({ ...manifest, textSize: -1 }), "note text exceeds 1 MiB or has an invalid size", 400);
    check(() => parseUploadManifest({ ...manifest, textSize: 1048577 }), "note text exceeds 1 MiB or has an invalid size", 413);
    const snapshots = new ExportSnapshots();
    const { token } = snapshots.start("doc", 1, "text", []);
    try {
        check(() => snapshots.chunk("missing", "doc", 1, 0), "invalid note export", 404);
        check(() => snapshots.chunk(token, "doc", 2, 0), "invalid note export", 409);
        check(() => snapshots.chunk(token, "doc", 1, 5), "invalid offset", 400);
    } finally {
        snapshots.dispose();
    }
});

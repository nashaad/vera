import { expect, test } from "bun:test";
import { ExportSnapshots } from "../../../extensions/notes/export-snapshots.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";

test("snapshot refusals retain messages and statuses", () => {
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
    const snapshots = new ExportSnapshots();
    const { token } = snapshots.start("doc", 1, "text");
    try {
        check(() => snapshots.chunk("missing", "doc", 1, 0), "invalid note export", 404);
        check(() => snapshots.chunk(token, "doc", 2, 0), "invalid note export", 409);
        check(() => snapshots.chunk(token, "doc", 1, 5), "invalid offset", 400);
    } finally {
        snapshots.dispose();
    }
});

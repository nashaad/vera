import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNotes } from "../../../extensions/notes/runtime.ts";

const profile = mkdtempSync(join(tmpdir(), "notes-trash-"));
afterEach(() => rmSync(profile, { recursive: true, force: true }));

test("a deleted folder is written to .trash with its notes, then removed", async () => {
    const notes = openNotes(profile);
    const context = { sessionId: "s", origin: { kind: "host" } } as never;
    const ask = async (name: string, payload: object): Promise<any> => notes.handle(name as never, payload as never, context);
    const one = await ask("library", { action: "createFolder", folder: null, title: "one" });
    const two = await ask("library", { action: "createFolder", folder: one.id, title: "two" });
    const kept = await ask("create", { title: "kept", text: "stays" });
    const inner = await ask("create", { title: "../inner", text: "deep text" });
    await ask("library", { action: "moveNote", id: inner.id, folder: two.id });
    const result = await ask("trash", { kind: "folder", id: one.id });
    expect(result.notes).toEqual([inner.id]);
    const [stamp] = readdirSync(join(profile, ".trash"));
    const exported = readdirSync(join(profile, ".trash", stamp!, "one", "two"));
    expect(exported).toHaveLength(1);
    expect(readFileSync(join(profile, ".trash", stamp!, "one", "two", exported[0]!), "utf8")).toBe("deep text");
    const left = await ask("library", { action: "entries", folder: null });
    expect(left.map((row: { id: string }) => row.id)).toEqual([kept.id]);
    notes.dispose();
});

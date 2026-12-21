import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { openBoardStore } from "../store";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

test("two processes each write 200 times to one file and no write is lost", async () => {
  const path = scratchPath("concurrent");
  const setup = openBoardStore(path);
  const boardId = setup.create("Shared", "person");
  setup.close();

  const writers = ["alpha", "beta"].map((author) =>
    Bun.spawn([process.execPath, join(import.meta.dir, "writer.ts"), path, boardId, author], {
      stdout: "pipe",
      stderr: "pipe",
    }),
  );
  const codes = await Promise.all(writers.map((writer) => writer.exited));
  expect(codes).toEqual([0, 0]);

  const check = openBoardStore(path);
  expect(check.read(boardId).elements.filter((element) => !element.isDeleted).length).toBe(400);
  check.close();

  const raw = new Database(path, { readonly: true });
  expect(raw.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  raw.close();
});

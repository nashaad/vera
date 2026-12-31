import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NotesProcess } from "../../extensions/notes/notes-process.ts";

const entry = resolve(import.meta.dir, "../../scripts/release-role-entry.ts");

function runRole(...args: string[]) {
    return Bun.spawnSync([process.execPath, entry, ...args], {
        env: {
            ...process.env,
            VERA_DEV_INSTANCE: "onebin dev",
            VERA_HOME: join(process.env.VERA_TEST_TEMP_BASE ?? "/tmp/vera-dev", "onebin-role-test"),
        },
        stdout: "pipe",
        stderr: "pipe",
    });
}

test("the dispatcher runs the CLI entrypoint", () => {
    const result = runRole("--vera-role=cli", "--help");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("Usage:");
});

test("the dispatcher runs the import child", () => {
    const result = runRole("--vera-role=import");
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("usage: session-import-child <path>");
});

test("the dispatcher runs the session search child", () => {
    // No query arrives before stdin ends, so the child stops without an answer.
    const result = runRole("--vera-role=session-search");
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toBe("");
});

test("the dispatcher runs the Notes process", async () => {
    expect(runRole("--vera-role=notes").stderr.toString()).toContain("vera-notes needs --profile <directory>");
    const root = mkdtempSync(join(tmpdir(), "vera-notes-role-"));
    const notes = new NotesProcess({ profile: root, command: [process.execPath, entry, "--vera-role=notes", "--profile", root] });
    try {
        expect(await notes.request("list", {}, undefined)).toEqual({ notes: [], next_cursor: null });
    } finally {
        await notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("the dispatcher rejects an unknown role", () => {
    const result = runRole("--vera-role=unknown");
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("Unknown Vera role: unknown");
});

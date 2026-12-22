import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { includedExtensions } from "../../src/extensions/included.ts";
import { maySuperviseSessions, SESSION_SUPERVISOR_ID } from "../../src/extensions/session-supervisor.ts";

const root = mkdtempSync(join(tmpdir(), "vera-supervisor-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function directory(...parts: string[]): string {
    const path = join(root, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
}

const includedCopy = directory("included", "activmem");
const included = [{ id: SESSION_SUPERVISOR_ID, path: includedCopy, core: false }];
const impostors = [
    ["a Home config entry", directory("home", "my-extensions", "activmem")],
    ["a plugin", directory("home", "plugins", "activmem")],
    ["a VERA_EXTENSIONS path", directory("checkout", "activmem")],
    ["a legacy folder", directory("home", "extensions", "activmem")],
    ["a folder inside the included copy", directory("included", "activmem", "nested")],
] as const;

test("@core the included copy supervises sessions, also when reached through a link", () => {
    const link = join(root, "link");
    symlinkSync(includedCopy, link);

    for (const path of [includedCopy, link]) {
        expect(maySuperviseSessions({ extensionId: SESSION_SUPERVISOR_ID, directory: path }, included)).toBe(true);
    }
});

test.each(impostors)("@core %s claiming the supervisor's id is refused", (_source, path) => {
    const caller = { extensionId: SESSION_SUPERVISOR_ID, directory: path };

    expect(maySuperviseSessions(caller, included)).toBe(false);
    expect(maySuperviseSessions(caller, [])).toBe(false);
    expect(maySuperviseSessions(caller)).toBe(false);
});

test("@core another extension at the included directory is refused", () => {
    expect(maySuperviseSessions({ extensionId: "example.scout", directory: includedCopy }, included)).toBe(false);
});

test("Vera includes no session supervisor yet", () => {
    expect(includedExtensions().map((extension) => extension.id)).not.toContain(SESSION_SUPERVISOR_ID);
});

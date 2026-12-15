import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readConfigFile, saveConfigFile } from "../../clients/desktop/src/config-file-edit.ts";
import { runAssignmentTask } from "../../clients/desktop/src/model-assignments/run-task.ts";
import { CONFIG_EXAMPLES } from "../../clients/ui/src/overlays/config-examples.ts";

const homes: string[] = [];

function home(files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "vera-config-file-"));
    homes.push(root);
    for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
    return root;
}

// The check the task process runs, called in this process.
function save(root: string, revision: string, text: string) {
    return saveConfigFile(root, revision, text, async (next) => {
        const reply = runAssignmentTask({ home: root, kind: "check-config", text: next });
        return reply.kind === "check-config" ? reply.problem : "wrong reply";
    });
}

afterEach(() => {
    for (const root of homes.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("@core a read returns the file in the home and reports a missing one", async () => {
    const root = home({ "config.json": "{\"schema_version\": 1}\n" });
    const read = await readConfigFile(root);
    expect(read).toMatchObject({ ok: true, name: "config.json", path: join(root, "config.json"), text: "{\"schema_version\": 1}\n" });
    const missing = await readConfigFile(home({}));
    expect(missing).toEqual({ ok: false, reason: "config.json does not exist in this Vera home." });
});

test("@core invalid JSON and non-object JSON are refused and leave the file unchanged", async () => {
    const original = "{\"tui\": {}}\n";
    const root = home({ "config.json": original });
    const read = await readConfigFile(root);
    if (!read.ok) throw new Error(read.reason);

    const broken = await save(root, read.revision, "{\"tui\": ");
    expect(broken).toMatchObject({ ok: false, kind: "error" });
    expect(broken.ok === false && broken.reason).toContain("config.json was not saved");
    expect(broken.ok === false && broken.reason).toContain("not valid JSON");

    for (const text of ["[]", "\"text\"", "42", "null", "true"]) {
        const refused = await save(root, read.revision, text);
        expect(refused).toMatchObject({ ok: false, kind: "error" });
        expect(refused.ok === false && refused.reason).toContain("top level must be a JSON object");
    }
    expect(readFileSync(join(root, "config.json"), "utf8")).toBe(original);
});

test("@core a valid object saves and the next save needs the new revision", async () => {
    const root = home({ "config.json": "{}\n" });
    const read = await readConfigFile(root);
    if (!read.ok) throw new Error(read.reason);
    const saved = await save(root, read.revision, "{\n  \"schema_version\": 1,\n  \"model\": \"example/model\"\n}\n");
    expect(saved.ok).toBe(true);
    expect(readFileSync(join(root, "config.json"), "utf8")).toBe("{\n  \"schema_version\": 1,\n  \"model\": \"example/model\"\n}\n");
    if (!saved.ok) throw new Error("save failed");
    const again = await save(root, read.revision, "{ \"schema_version\": 1, \"model\": \"example/other\" }\n");
    expect(again).toMatchObject({ ok: false, kind: "conflict", reason: "This file changed on disk." });
    expect(readFileSync(join(root, "config.json"), "utf8")).toBe("{\n  \"schema_version\": 1,\n  \"model\": \"example/model\"\n}\n");
    const fresh = await save(root, saved.revision, "{ \"schema_version\": 1, \"model\": \"example/new\" }\n");
    expect(fresh.ok).toBe(true);
});

test("@core a stale revision on disk is refused and the disk text is offered", async () => {
    const root = home({ "config.json": "{\"schema_version\": 1, \"model\": \"example/1\"}\n" });
    const read = await readConfigFile(root);
    if (!read.ok) throw new Error(read.reason);
    writeFileSync(join(root, "config.json"), "{\"schema_version\": 1, \"model\": \"example/2\"}\n");
    const stale = await save(root, read.revision, "{\"schema_version\": 1, \"model\": \"example/3\"}\n");
    expect(stale).toMatchObject({ ok: false, kind: "conflict", reason: "This file changed on disk.", disk: { text: "{\"schema_version\": 1, \"model\": \"example/2\"}\n" } });
    expect(readFileSync(join(root, "config.json"), "utf8")).toBe("{\"schema_version\": 1, \"model\": \"example/2\"}\n");
});

test("@core a malformed revision is refused", async () => {
    const root = home({ "config.json": "{}\n" });
    expect(await save(root, "not-a-revision", "{}\n")).toMatchObject({ ok: false, kind: "error" });
});

test("every config example merges into a minimal config and saves", async () => {
    const base = { schema_version: 1, model: "example/model" };
    for (const example of CONFIG_EXAMPLES) {
        const root = home({ "config.json": `${JSON.stringify(base, null, 4)}\n` });
        const read = await readConfigFile(root);
        if (!read.ok) throw new Error(read.reason);
        const overrides = JSON.parse(`{${example.snippet}}`) as Record<string, unknown>;
        const merged = { ...base, ...overrides };
        const saved = await save(root, read.revision, `${JSON.stringify(merged, null, 4)}\n`);
        if (!saved.ok) throw new Error(`${example.title}: ${saved.reason}`);
        expect(JSON.parse(readFileSync(join(root, "config.json"), "utf8"))).toEqual(merged);
    }
});

test("a setting the loader refuses is not saved", async () => {
    const original = '{ "schema_version": 1, "model": "example/model" }\n';
    const root = home({ "config.json": original });
    const read = await readConfigFile(root);
    if (!read.ok) throw new Error(read.reason);
    const bad = '{ "schema_version": 1, "model": "example/model", "approval_mode": "banana" }\n';
    expect(await save(root, read.revision, bad)).toMatchObject({ ok: false });
    expect(readFileSync(join(root, "config.json"), "utf8")).toBe(original);
});

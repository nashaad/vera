import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COORDINATOR_AGENT, THREAD_AGENT } from "../../../extensions/projects/agents.ts";
import { reopenOnTurnStart } from "../../../extensions/projects/extension.ts";
import { openProjects, type ProjectsRuntime } from "../../../extensions/projects/runtime.ts";
import { MAX_PROJECTS } from "../../../extensions/projects/limits.ts";
import { ProjectStore } from "../../../extensions/projects/store.ts";
import type { ProjectsRequestName } from "../../../extensions/projects/request-names.ts";
import { ProjectRefusal } from "../../../extensions/projects/store/refusal.ts";
import type {
    ProjectDescription,
    ProjectRecord,
    ProjectSession,
    ProjectPlanResult,
    ProjectSummary,
    SessionPlan,
    ThreadReport,
    Values,
} from "../../../extensions/projects/types.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";

const PLAN_TEXT = "# Plan\n\n## Open questions\n";
const homes: string[] = [];

interface Harness {
    readonly dir: string;
    readonly root: string;
    readonly runtime: ProjectsRuntime;
    readonly clock: { now: number };
}

afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function harness(): Harness {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const clock = { now: 1_765_000_000_000 };
    return { dir, root: join(profile, "projects"), runtime: openProjects(profile, { now: () => clock.now }), clock };
}

function request<T = unknown>(h: Harness, name: ProjectsRequestName, payload?: JsonValue): T {
    return h.runtime.handle(name, payload) as unknown as T;
}

function existingFolder(h: Harness, name: string): string {
    const folder = join(h.dir, name);
    mkdirSync(folder, { recursive: true });
    return realpathSync(folder);
}

interface DeleteResult {
    readonly deleted: true;
    readonly sessions: readonly string[];
}

function failure(run: () => unknown): ProjectRefusal {
    try {
        run();
    } catch (error) {
        if (error instanceof ProjectRefusal) return error;
        throw error;
    }
    throw new Error("Expected a ProjectRefusal");
}

async function failureAsync(run: () => unknown | Promise<unknown>): Promise<ProjectRefusal> {
    try {
        await run();
    } catch (error) {
        if (error instanceof ProjectRefusal) return error;
        throw error;
    }
    throw new Error("Expected a ProjectRefusal");
}

function indexPath(h: Harness): string {
    return join(h.root, "resolved.index");
}

function resolvedIndex(h: Harness): string {
    try {
        return readFileSync(indexPath(h), "utf8");
    } catch {
        return "";
    }
}

async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeoutMs) throw new Error("condition not met in time");
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

function create(h: Harness, title: string, ask = ""): string {
    return request<{ id: string }>(h, "create", { title, ask }).id;
}

function addSession(
    h: Harness,
    projectId: string,
    sessionId: string,
    role: "coordinator" | "thread" = "thread",
): ProjectSession {
    return request<{ session: ProjectSession }>(h, "add-session", {
        project_id: projectId,
        session_id: sessionId,
        role,
    }).session;
}

function reportThread(
    h: Harness,
    projectId: string,
    sessionId: string,
    status: string,
    summary: string,
): { report: ThreadReport; updated_at: number } {
    return request(h, "report-thread", {
        project_id: projectId,
        session_id: sessionId,
        status,
        summary,
    });
}

function setValues(
    h: Harness,
    projectId: string,
    set: Record<string, JsonValue | null>,
    sessionId?: string,
): { values: Values; updated_at: number } {
    const payload: Record<string, JsonValue> = {
        project_id: projectId,
        set: Object.fromEntries(Object.entries(set).map(([key, value]) => [key, { value, by: "test" }])),
    };
    if (sessionId !== undefined) payload.session_id = sessionId;
    return request(h, "set-values", payload);
}

const DESCRIPTION_TEMPLATE = "## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n";
const TEMPLATE_VERSION = hash(DESCRIPTION_TEMPLATE);

function hash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

function getDescription(h: Harness, projectId: string): ProjectDescription {
    return request(h, "get-description", { project_id: projectId });
}

function setDescription(
    h: Harness,
    projectId: string,
    text: string,
    baseVersion: string,
): { version: string; updated_at: number } {
    return request(h, "set-description", { project_id: projectId, text, base_version: baseVersion });
}

test("@core projects: create makes the record, folder and plan", () => {
    const h = harness();
    const created = request<{ id: string }>(h, "create", {
        title: "Chart the crow's route",
        ask: "Find where the shiny buttons went.",
    });
    expect(created.id).toMatch(/^proj_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    const folder = join(h.root, created.id);
    expect(readFileSync(join(folder, "plan.md"), "utf8")).toBe(PLAN_TEXT);
    expect(existsSync(join(folder, "project.json"))).toBe(true);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, "plan.md")).mode & 0o777).toBe(0o600);
    expect(statSync(join(folder, "project.json")).mode & 0o777).toBe(0o600);
    expect(request<ProjectRecord>(h, "get", { id: created.id })).toEqual({
        schema_version: 1,
        id: created.id,
        title: "Chart the crow's route",
        ask: "Find where the shiny buttons went.",
        folders: [],
        created_at: h.clock.now,
        updated_at: h.clock.now,
        sessions: [],
        values: {},
    });
    expect(request<{ project: null }>(h, "for-session", { session_id: "missing-session" })).toEqual({ project: null });
});

test("@core projects: create stores the canonical folder list and makes the files directory", () => {
    const h = harness();
    const source = existingFolder(h, "crow-source");
    const docs = existingFolder(h, "crow-docs");
    const created = request<{ id: string }>(h, "create", {
        title: "Crow chart",
        folders: [source, `${source}/`, docs],
    });
    expect(request<ProjectRecord>(h, "get", { id: created.id }).folders).toEqual([source, docs]);
    expect(existsSync(join(h.root, created.id, "files"))).toBe(true);
    expect(statSync(join(h.root, created.id, "files")).mode & 0o777).toBe(0o700);
    expect(failure(() => request(h, "create", {
        title: "Too many",
        folders: Array.from({ length: 33 }, (_, index) => `/tmp/folder-${index}`),
    })).status).toBe(400);
    expect(failure(() => request(h, "create", { title: "Relative", folders: ["crow"] })).status).toBe(400);
    expect(failure(() => request(h, "create", { title: "Missing", folders: [join(h.dir, "missing")] })).status).toBe(400);
    const file = join(h.dir, "notes.txt");
    writeFileSync(file, "crow");
    expect(failure(() => request(h, "create", { title: "File", folders: [file] })).status).toBe(400);
});

test("@core projects: add-folder and remove-folder keep the list deduped and capped", () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const a = existingFolder(h, "crow-a");
    const b = existingFolder(h, "crow-b");
    expect(request<{ folders: string[]; updated_at: number }>(h, "add-folder", { project_id: id, folder: a }))
        .toEqual({ folders: [a], updated_at: h.clock.now });
    h.clock.now += 100;
    expect(request<{ folders: string[] }>(h, "add-folder", { project_id: id, folder: `${b}/` }).folders)
        .toEqual([a, b]);
    expect(request<{ updated_at: number }>(h, "add-folder", { project_id: id, folder: a }).updated_at)
        .toBe(h.clock.now);
    expect(failure(() => request(h, "add-folder", { project_id: id, folder: "crow" })).status).toBe(400);
    expect(failure(() => request(h, "add-folder", { project_id: id, folder: 7 })).status).toBe(400);
    expect(failure(() => request(h, "add-folder", { project_id: "proj_00000000000000000000000000", folder: a }))
        .status).toBe(404);

    for (let index = 0; index < 30; index += 1) {
        request(h, "add-folder", { project_id: id, folder: existingFolder(h, `fill-${index}`) });
    }
    expect(request<ProjectRecord>(h, "get", { id }).folders).toHaveLength(32);
    expect(failure(() => request(h, "add-folder", { project_id: id, folder: existingFolder(h, "over") })).status)
        .toBe(409);

    expect(request<{ folders: string[] }>(h, "remove-folder", { project_id: id, folder: a }).folders)
        .toContain(b);
    expect(request<ProjectRecord>(h, "get", { id }).folders).not.toContain(a);
    expect(failure(() => request(h, "remove-folder", { project_id: id, folder: a })).status).toBe(404);
    expect(request<{ folders: string[] }>(h, "remove-folder", { project_id: id, folder: b }).folders)
        .toHaveLength(30);
});

test("@core projects: add-folder refuses a missing path and a file", () => {
    const h = harness();
    const id = create(h, "Crow chart");
    expect(failure(() => request(h, "add-folder", {
        project_id: id,
        folder: join(h.dir, "missing"),
    })).status).toBe(400);
    const file = join(h.dir, "notes.txt");
    writeFileSync(file, "crow");
    expect(failure(() => request(h, "add-folder", { project_id: id, folder: file })).status).toBe(400);
});

test.skipIf(process.platform === "win32")("@core projects: a symlink to a listed folder adds nothing", () => {
    const h = harness();
    const source = existingFolder(h, "crow-source");
    const link = join(h.dir, "crow-link");
    symlinkSync(source, link);
    const created = request<{ id: string }>(h, "create", { title: "Crow chart", folders: [source] });
    const before = request<ProjectRecord>(h, "get", { id: created.id });
    expect(request<{ folders: string[]; updated_at: number }>(h, "add-folder", {
        project_id: created.id,
        folder: link,
    })).toEqual({ folders: [source], updated_at: before.updated_at });
});

test("@core projects: a listed folder that disappears stays on read and can still be removed", () => {
    const h = harness();
    const folder = existingFolder(h, "crow-source");
    const created = request<{ id: string }>(h, "create", { title: "Crow chart", folders: [folder] });
    rmSync(folder, { recursive: true });
    expect(request<ProjectRecord>(h, "get", { id: created.id }).folders).toEqual([folder]);
    expect(request<{ folders: string[] }>(h, "remove-folder", {
        project_id: created.id,
        folder,
    }).folders).toEqual([]);
});

test("@core projects: a legacy single folder reads as a list and the next save writes the list", () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const path = join(h.root, id, "project.json");
    const stored = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    delete stored.folders;
    stored.folder = "/tmp/legacy-crow";
    writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);

    expect(request<ProjectRecord>(h, "get", { id }).folders).toEqual(["/tmp/legacy-crow"]);
    expect((JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>).folder).toBe("/tmp/legacy-crow");
    addSession(h, id, "thread-1");
    expect(request<SessionPlan>(h, "for-session", { session_id: "thread-1" }).project?.folders)
        .toEqual(["/tmp/legacy-crow"]);

    h.clock.now += 100;
    request(h, "update", { id, title: "Renamed" });
    const saved = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    expect(saved.folders).toEqual(["/tmp/legacy-crow"]);
    expect(saved.folder).toBeUndefined();
});

test("@core projects: a record with a bad folder list fails to decode", () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const path = join(h.root, id, "project.json");
    for (const bad of [["relative"], [7], "not-a-list", Array.from({ length: 33 }, (_, index) => `/tmp/${index}`)]) {
        const record = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
        record.folders = bad;
        writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
        expect(failure(() => request(h, "get", { id })).status).toBe(409);
    }
});

test("@core projects: create writes the description template at its content hash", () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const path = join(h.root, id, "description.md");
    expect(readFileSync(path, "utf8")).toBe(DESCRIPTION_TEMPLATE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const record = JSON.parse(readFileSync(join(h.root, id, "project.json"), "utf8")) as Record<string, unknown>;
    expect(record.description_version).toBeUndefined();
    expect(getDescription(h, id)).toEqual({
        text: DESCRIPTION_TEMPLATE,
        version: TEMPLATE_VERSION,
        updated_at: h.clock.now,
    });
});

test("@core projects: set-description replaces the text, moves the version and the project time", () => {
    const h = harness();
    const first = create(h, "First project");
    h.clock.now += 10;
    const second = create(h, "Second project");
    h.clock.now += 10;
    const text = "## Goals\n\nFind the shiny buttons.\n";
    expect(setDescription(h, first, text, TEMPLATE_VERSION)).toEqual({ version: hash(text), updated_at: h.clock.now });
    expect(readFileSync(join(h.root, first, "description.md"), "utf8")).toBe(text);
    expect(getDescription(h, first)).toEqual({ text, version: hash(text), updated_at: h.clock.now });
    expect(request<ProjectRecord>(h, "get", { id: first })).not.toHaveProperty("description_version");
    expect(request<{ projects: ProjectSummary[] }>(h, "list", {}).projects.map((project) => project.id))
        .toEqual([first, second]);
    h.clock.now += 10;
    const budget = "## Budget\n\nThree crows.\n";
    expect(setDescription(h, first, budget, hash(text)))
        .toEqual({ version: hash(budget), updated_at: h.clock.now });
    expect(getDescription(h, first).version).toBe(hash(budget));
});

test("@core projects: an unchanged description writes nothing and keeps its version", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const path = join(h.root, id, "description.md");
    const recordPath = join(h.root, id, "project.json");
    const before = getDescription(h, id);
    const beforeFile = statSync(path).mtimeMs;
    const beforeRecord = statSync(recordPath).mtimeMs;
    const token = readFileSync(join(h.root, "index.token"), "utf8");
    h.clock.now += 100;
    expect(setDescription(h, id, DESCRIPTION_TEMPLATE, TEMPLATE_VERSION)).toEqual({
        version: before.version,
        updated_at: before.updated_at,
    });
    expect(statSync(path).mtimeMs).toBe(beforeFile);
    expect(statSync(recordPath).mtimeMs).toBe(beforeRecord);
    expect(readFileSync(join(h.root, "index.token"), "utf8")).toBe(token);

    rmSync(path);
    expect(setDescription(h, id, DESCRIPTION_TEMPLATE, TEMPLATE_VERSION)).toEqual({
        version: before.version,
        updated_at: before.updated_at,
    });
    expect(existsSync(path)).toBe(false);
});

test("@core projects: a stale description version is refused and keeps the text", () => {
    const h = harness();
    const id = create(h, "Crow project");
    setDescription(h, id, "first", TEMPLATE_VERSION);
    h.clock.now += 100;
    const stale = failure(() => setDescription(h, id, "second", TEMPLATE_VERSION));
    expect(stale.status).toBe(409);
    expect(stale.code).toBe("stale_description_version");
    expect(stale.message).toContain(`current description version is ${hash("first")}`);
    expect(getDescription(h, id)).toMatchObject({ text: "first", version: hash("first") });
    expect(setDescription(h, id, "second", hash("first")).version).toBe(hash("second"));
    expect(getDescription(h, id).text).toBe("second");
});

test("@core projects: an unchanged description is compared by its stored bytes", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const text = "ab\uD800cd";
    const written = setDescription(h, id, text, TEMPLATE_VERSION);
    const stored = getDescription(h, id);
    expect(stored.text).toBe("ab\uFFFDcd");
    expect(stored.version).toBe(written.version);
    const path = join(h.root, id, "description.md");
    const recordPath = join(h.root, id, "project.json");
    const beforeFile = statSync(path).mtimeMs;
    const beforeRecord = statSync(recordPath).mtimeMs;
    h.clock.now += 100;
    expect(setDescription(h, id, text, written.version)).toEqual({
        version: written.version,
        updated_at: written.updated_at,
    });
    expect(statSync(path).mtimeMs).toBe(beforeFile);
    expect(statSync(recordPath).mtimeMs).toBe(beforeRecord);
});

test("@core projects: the version hashes the stored bytes, not the decoded text", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const path = join(h.root, id, "description.md");
    const first = Buffer.from([0x68, 0xff, 0xfe, 0x69]);
    const second = Buffer.from([0x68, 0xfd, 0xfc, 0x69]);
    writeFileSync(path, first);
    const one = getDescription(h, id);
    expect(one.version).toBe(createHash("sha256").update(first).digest("hex"));
    expect(one.text).toBe("h\uFFFD\uFFFDi");
    writeFileSync(path, second);
    const two = getDescription(h, id);
    expect(two.version).toBe(createHash("sha256").update(second).digest("hex"));
    expect(two.text).toBe(one.text);
    expect(two.version).not.toBe(one.version);
});

test("@core projects: a hand edit makes a held version stale and a revert brings it back", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const path = join(h.root, id, "description.md");
    const first = "## Goals\n\nfirst\n";
    const version = setDescription(h, id, first, TEMPLATE_VERSION).version;
    const setAt = h.clock.now;
    h.clock.now += 100;
    const handEdit = "## Goals\n\nhand edit\n";
    writeFileSync(path, handEdit);
    const refused = failure(() => setDescription(h, id, "second", version));
    expect(refused.status).toBe(409);
    expect(refused.code).toBe("stale_description_version");
    expect(readFileSync(path, "utf8")).toBe(handEdit);

    const afterEdit = getDescription(h, id);
    expect(afterEdit).toEqual({ text: handEdit, version: hash(handEdit), updated_at: setAt });
    expect(setDescription(h, id, "second", afterEdit.version).version).toBe(hash("second"));

    writeFileSync(path, first);
    expect(getDescription(h, id).version).toBe(version);
    expect(setDescription(h, id, "third", version).version).toBe(hash("third"));
});

test("@core projects: description limits refuse without a write", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const exact = "a".repeat(65_536);
    expect(setDescription(h, id, exact, TEMPLATE_VERSION)).toEqual({ version: hash(exact), updated_at: h.clock.now });
    const before = getDescription(h, id);
    expect(failure(() => setDescription(h, id, "a".repeat(65_537), hash(exact))).status).toBe(400);
    expect(failure(() => request(h, "set-description", { project_id: id, text: 5, base_version: hash(exact) })).status)
        .toBe(400);
    for (const bad of [
        1,
        null,
        {},
        [],
        "",
        "1",
        "a".repeat(63),
        "a".repeat(65),
        "A".repeat(64),
        "g".repeat(64),
        "oversized",
    ]) {
        expect(failure(() => request(h, "set-description", { project_id: id, text: "x", base_version: bad })).status)
            .toBe(400);
    }
    expect(failure(() => request(h, "set-description", { project_id: id, text: "x" })).status).toBe(400);
    expect(getDescription(h, id)).toEqual(before);
    expect(failure(() => request(h, "get-description", { project_id: "proj_00000000000000000000000000" })).status)
        .toBe(404);
});

test("@core projects: the description cap counts UTF-8 bytes", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const multibyte = "é".repeat(32_768);
    expect(Buffer.byteLength(multibyte, "utf8")).toBe(65_536);
    expect(setDescription(h, id, multibyte, TEMPLATE_VERSION)).toEqual({
        version: hash(multibyte),
        updated_at: h.clock.now,
    });
    const over = `${multibyte}a`;
    expect(Buffer.byteLength(over, "utf8")).toBe(65_537);
    expect(failure(() => setDescription(h, id, over, hash(multibyte))).status).toBe(400);
    expect(getDescription(h, id).text).toBe(multibyte);
});

test("@core projects: a record that carries description_version is read and ignored", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const path = join(h.root, id, "project.json");
    const record = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, `${JSON.stringify({ ...record, description_version: 7 }, null, 2)}\n`);
    const got = request<Record<string, unknown>>(h, "get", { id });
    expect(got.description_version).toBeUndefined();
    expect(got.updated_at).toBe(record.updated_at);
    expect(getDescription(h, id)).toEqual({
        text: DESCRIPTION_TEMPLATE,
        version: TEMPLATE_VERSION,
        updated_at: h.clock.now,
    });
    expect(setDescription(h, id, "new", TEMPLATE_VERSION).version).toBe(hash("new"));
});

test("@core projects: a non-regular description is refused without opening it", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const path = join(h.root, id, "description.md");

    rmSync(path);
    mkdirSync(path);
    const directory = failure(() => getDescription(h, id));
    expect(directory.status).toBe(409);
    expect(directory.message).toBe(`project description is not a regular file ${path}`);
    expect(request<{ total: number }>(h, "list", {}).total).toBe(1);
    expect(request<ProjectRecord>(h, "get", { id }).id).toBe(id);
    const directorySet = failure(() => setDescription(h, id, "new", TEMPLATE_VERSION));
    expect(directorySet.status).toBe(409);
    expect(directorySet.message).toBe(`project description is not a regular file ${path}`);
    rmSync(path, { recursive: true, force: true });

    symlinkSync("description.md", path);
    const loop = failure(() => getDescription(h, id));
    expect(loop.status).toBe(409);
    expect(loop.message).toBe(`project description is not a regular file ${path}`);
    expect(failure(() => setDescription(h, id, "new", "oversized")).status).toBe(409);
    rmSync(path);

    execFileSync("mkfifo", [path]);
    const started = Date.now();
    const fifo = failure(() => getDescription(h, id));
    expect(fifo.status).toBe(409);
    expect(fifo.message).toBe(`project description is not a regular file ${path}`);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(failure(() => setDescription(h, id, "new", "oversized")).status).toBe(409);
    rmSync(path);
});

test("@core projects: an oversized description is refused and still replaceable", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const path = join(h.root, id, "description.md");
    writeFileSync(path, "a".repeat(65_537));
    chmodSync(path, 0o000);
    try {
        const refused = failure(() => getDescription(h, id));
        expect(refused.status).toBe(409);
        expect(refused.message).toBe("project description is larger than 65536 bytes");
        expect(request<{ total: number }>(h, "list", {}).total).toBe(1);
        expect(request<ProjectRecord>(h, "get", { id }).id).toBe(id);
    } finally {
        chmodSync(path, 0o600);
    }

    const stale = failure(() => setDescription(h, id, "replacement", TEMPLATE_VERSION));
    expect(stale.status).toBe(409);
    expect(stale.message).toBe("project description is larger than 65536 bytes");
    expect(statSync(path).size).toBe(65_537);

    const text = "## Goals\n\nreplacement\n";
    expect(setDescription(h, id, text, "oversized")).toEqual({ version: hash(text), updated_at: h.clock.now });
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(getDescription(h, id)).toEqual({ text, version: hash(text), updated_at: h.clock.now });

    const late = failure(() => setDescription(h, id, "again", "oversized"));
    expect(late.status).toBe(400);
    expect(readFileSync(path, "utf8")).toBe(text);
});

test("@core projects: a description is read on demand and a missing file reads as the template", () => {
    const h = harness();
    const id = create(h, "Crow project");
    setDescription(h, id, "## Goals\n\nfirst\n", TEMPLATE_VERSION);
    const stored = getDescription(h, id);
    h.runtime.dispose();
    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now });
    const runtime = { ...h, runtime: reopened };
    expect(getDescription(runtime, id)).toEqual(stored);

    h.clock.now += 100;
    const handEdit = "## Goals\n\nhand edit\n";
    writeFileSync(join(h.root, id, "description.md"), handEdit);
    expect(getDescription(runtime, id)).toEqual({
        text: handEdit,
        version: hash(handEdit),
        updated_at: stored.updated_at,
    });

    rmSync(join(h.root, id, "description.md"));
    expect(existsSync(join(h.root, id, "description.md"))).toBe(false);
    expect(getDescription(runtime, id)).toEqual({
        text: DESCRIPTION_TEMPLATE,
        version: TEMPLATE_VERSION,
        updated_at: stored.updated_at,
    });
    expect(existsSync(join(h.root, id, "description.md"))).toBe(false);

    const path = join(h.root, id, "description.md");
    writeFileSync(path, "secret");
    chmodSync(path, 0o000);
    try {
        expect(request<{ total: number }>(runtime, "list", {}).total).toBe(1);
        expect(request<ProjectRecord>(runtime, "get", { id }).id).toBe(id);
        expect(failure(() => getDescription(runtime, id)).status).toBe(409);
    } finally {
        chmodSync(path, 0o600);
    }
    reopened.dispose();
});

test("@core projects: list, get, refresh and for-session never open a description", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const id = store.create({ title: "Crow project" }).id;
    const session = "proof-thread-1";
    store.addSession({ projectId: id, sessionId: session, role: "thread" });
    store.setDescription({ projectId: id, text: "x".repeat(1_000), baseVersion: TEMPLATE_VERSION });
    const path = join(profile, "projects", id, "description.md");

    rmSync(path);
    symlinkSync("description.md", path);
    expect(store.list({}).total).toBe(1);
    expect(store.get(id).id).toBe(id);
    expect(store.forSession(session).project?.id).toBe(id);
    store.dispose();

    const reopened = new ProjectStore(profile);
    expect(reopened.list({}).total).toBe(1);
    expect(reopened.get(id).id).toBe(id);
    expect(reopened.forSession(session).project?.id).toBe(id);
    expect(() => reopened.getDescription(id)).toThrow("project description is not a regular file");

    rmSync(path);
    mkdirSync(path);
    expect(reopened.list({}).total).toBe(1);
    expect(reopened.get(id).id).toBe(id);
    expect(reopened.forSession(session).project?.id).toBe(id);
    expect(() => reopened.getDescription(id)).toThrow("project description is not a regular file");
    reopened.dispose();

    const directoryReopened = new ProjectStore(profile);
    expect(directoryReopened.list({}).total).toBe(1);
    expect(directoryReopened.get(id).id).toBe(id);
    expect(directoryReopened.forSession(session).project?.id).toBe(id);
    directoryReopened.dispose();
});

test("@core projects: a failed record write restores an oversized description", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const id = store.create({ title: "Crow project" }).id;
    const folder = join(profile, "projects", id);
    const path = join(folder, "description.md");
    writeFileSync(path, "a".repeat(65_537));

    const internals = store as unknown as { writeRecord: (record: ProjectRecord) => void };
    const original = internals.writeRecord.bind(store);
    internals.writeRecord = () => {
        throw new Error("record write failed");
    };
    try {
        expect(() => store.setDescription({ projectId: id, text: "new", baseVersion: "oversized" }))
            .toThrow("record write failed");
    } finally {
        internals.writeRecord = original;
    }
    expect(statSync(path).size).toBe(65_537);
    expect(() => store.getDescription(id)).toThrow("project description is larger than 65536 bytes");
    expect(readdirSync(folder).some((name) => name.endsWith(".old"))).toBe(false);
    expect(store.setDescription({ projectId: id, text: "new", baseVersion: "oversized" }).version).toBe(hash("new"));
    expect(store.getDescription(id)).toMatchObject({ text: "new", version: hash("new") });
    store.dispose();
});

test("@core projects: a failed description write leaves the old text and version", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const id = store.create({ title: "Crow project" }).id;
    store.setDescription({ projectId: id, text: "first", baseVersion: TEMPLATE_VERSION });
    const folder = join(profile, "projects", id);

    chmodSync(folder, 0o500);
    try {
        expect(() => store.setDescription({ projectId: id, text: "second", baseVersion: hash("first") }))
            .toThrow();
    } finally {
        chmodSync(folder, 0o700);
    }
    expect(store.getDescription(id)).toMatchObject({ text: "first", version: hash("first") });
    expect(store.setDescription({ projectId: id, text: "second", baseVersion: hash("first") }).version)
        .toBe(hash("second"));

    const internals = store as unknown as { writeRecord: (record: ProjectRecord) => void };
    const original = internals.writeRecord.bind(store);
    internals.writeRecord = () => {
        throw new Error("record write failed");
    };
    try {
        expect(() => store.setDescription({ projectId: id, text: "third", baseVersion: hash("second") }))
            .toThrow("record write failed");
    } finally {
        internals.writeRecord = original;
    }
    expect(store.getDescription(id)).toMatchObject({ text: "second", version: hash("second") });
    const record = JSON.parse(readFileSync(join(folder, "project.json"), "utf8")) as Record<string, unknown>;
    expect(record.description_version).toBeUndefined();

    rmSync(join(folder, "description.md"));
    internals.writeRecord = () => {
        throw new Error("record write failed");
    };
    try {
        expect(() => store.setDescription({ projectId: id, text: "third", baseVersion: TEMPLATE_VERSION }))
            .toThrow("record write failed");
    } finally {
        internals.writeRecord = original;
    }
    expect(existsSync(join(folder, "description.md"))).toBe(false);
    expect(store.getDescription(id)).toMatchObject({ text: DESCRIPTION_TEMPLATE, version: TEMPLATE_VERSION });
    expect(store.setDescription({ projectId: id, text: "third", baseVersion: TEMPLATE_VERSION }).version)
        .toBe(hash("third"));
    store.dispose();
});

test("@core projects: for-project returns the project plan, and no project for an unknown id", () => {
    const h = harness();
    const id = create(h, "Crow chart");
    expect(request<ProjectPlanResult>(h, "for-project", { project_id: id })).toEqual({
        project: {
            id,
            title: "Crow chart",
            folder: join(h.root, id),
            files: join(h.root, id, "files"),
            folders: [],
            plan_path: join(h.root, id, "plan.md"),
        },
    });
    expect(request<ProjectPlanResult>(h, "for-project", { project_id: "proj_00000000000000000000000000" }))
        .toEqual({ project: null });
});

test("@core projects: list-files sorts by modified time and pages with a cursor", async () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const files = join(h.root, id, "files");
    writeFileSync(join(files, "a.md"), "a");
    writeFileSync(join(files, "b.md"), "bb");
    writeFileSync(join(files, ".DS_Store"), "junk");
    mkdirSync(join(files, "notes"));
    utimesSync(join(files, "a.md"), new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    utimesSync(join(files, "notes"), new Date(1_700_000_100_000), new Date(1_700_000_100_000));
    utimesSync(join(files, "b.md"), new Date(1_700_000_200_000), new Date(1_700_000_200_000));

    const first = await request<{
        folder: string;
        root: string;
        files: { name: string; kind: string; size: number; modified_at: number }[];
        total: number;
        next_cursor: { modified_at: number; name: string } | null;
        truncated: boolean;
    }>(h, "list-files", { project_id: id, limit: 2 });
    expect(first.folder).toBe(files);
    expect(first.root).toBe(files);
    expect(first.files.map((entry) => [entry.name, entry.kind])).toEqual([["b.md", "file"], ["notes", "folder"]]);
    expect(first.total).toBe(3);
    expect(first.next_cursor).toEqual({ modified_at: 1_700_000_100_000, name: "notes" });
    expect(first.truncated).toBe(false);

    const second = await request<{ files: { name: string }[]; next_cursor: unknown }>(h, "list-files", {
        project_id: id,
        limit: 2,
        cursor: first.next_cursor!,
    });
    expect(second.files.map((entry) => entry.name)).toEqual(["a.md"]);
    expect(second.next_cursor).toBeNull();
});

test("@core projects: list-files caps the scan at 20,000 entries and pages what it scanned", async () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const files = join(h.root, id, "files");
    for (let index = 0; index <= 20_000; index += 1) {
        writeFileSync(join(files, `f${String(index).padStart(5, "0")}.md`), "x");
    }
    const started = performance.now();
    const first = await request<{
        files: { name: string }[];
        total: number;
        next_cursor: { modified_at: number; name: string } | null;
        truncated: boolean;
    }>(h, "list-files", { project_id: id, limit: 1_000 });
    const elapsed = performance.now() - started;
    expect(first.total).toBe(20_000);
    expect(first.files).toHaveLength(100);
    expect(first.truncated).toBe(true);
    expect(elapsed).toBeLessThan(2_000);

    const second = await request<{ files: { name: string }[]; next_cursor: typeof first.next_cursor }>(h, "list-files", {
        project_id: id,
        limit: 100,
        cursor: first.next_cursor,
    });
    expect(second.files).toHaveLength(100);
    expect(second.files[0]!.name).not.toBe(first.files[0]!.name);
});

test("@core projects: list-files reads a missing folder as empty and refuses an unreadable one", async () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const files = join(h.root, id, "files");
    rmSync(files, { recursive: true, force: true });
    expect(await request<{
        folder: string;
        root: string;
        files: unknown[];
        total: number;
        next_cursor: unknown;
        truncated: boolean;
    }>(h, "list-files", { project_id: id })).toEqual({
        folder: files,
        root: files,
        files: [],
        total: 0,
        next_cursor: null,
        truncated: false,
    });

    mkdirSync(files);
    writeFileSync(join(files, "a.md"), "a");
    chmodSync(files, 0o000);
    try {
        const refused = await failureAsync(() => request(h, "list-files", { project_id: id }));
        expect(refused.status).toBe(409);
        expect(refused.message).toContain("project files folder could not be read");
    } finally {
        chmodSync(files, 0o700);
    }
});

test("@core projects: list-files validates the project, cursor and limit", async () => {
    const h = harness();
    const id = create(h, "Crow chart");
    expect((await failureAsync(() => request(h, "list-files", { project_id: "bad id" }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", { project_id: "proj_00000000000000000000000000" }))).status)
        .toBe(404);
    expect((await failureAsync(() => request(h, "list-files", {
        project_id: id,
        cursor: { modified_at: -1, name: "a.md" },
    }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", {
        project_id: id,
        cursor: { modified_at: 1, name: "a/b.md" },
    }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", {
        project_id: id,
        cursor: { modified_at: 1, name: "." },
    }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", {
        project_id: id,
        cursor: { modified_at: 1, name: ".." },
    }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", {
        project_id: id,
        cursor: { modified_at: 1, name: "a\\b.md" },
    }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", {
        project_id: id,
        cursor: { modified_at: 1, name: "a\0b.md" },
    }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", {
        project_id: id,
        cursor: { modified_at: Date.now() + 60_000, name: "a.md" },
    }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", { project_id: id, folder: "relative" }))).status).toBe(400);
    const outside = existingFolder(h, "outside");
    expect((await failureAsync(() => request(h, "list-files", { project_id: id, folder: outside }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", { project_id: id, folder: join(h.dir, "missing") }))).status)
        .toBe(409);
    expect((await failureAsync(() => request(h, "list-files", { project_id: id, limit: 0 }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-files", { project_id: id, limit: "many" }))).status).toBe(400);
});

test("@core projects: list-roots names each project folder and adds files only when it has entries", async () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const files = join(h.root, id, "files");
    const filesRoot = realpathSync(files);
    expect(await request<{ roots: unknown[] }>(h, "list-roots", { project_id: id })).toEqual({ roots: [] });

    writeFileSync(join(files, "notes.md"), "x");
    expect(await request<{ roots: unknown[] }>(h, "list-roots", { project_id: id })).toEqual({
        roots: [{ name: "files", path: filesRoot, kind: "files" }],
    });

    const outside = existingFolder(h, "crow-outside");
    writeFileSync(join(outside, "secret.md"), "secret");
    symlinkSync(join(outside, "secret.md"), join(files, "escape.md"));
    rmSync(join(files, "notes.md"));
    expect(await request<{ roots: unknown[] }>(h, "list-roots", { project_id: id })).toEqual({ roots: [] });
    writeFileSync(join(files, "notes.md"), "x");

    const web = existingFolder(h, "crow-web");
    const docs = existingFolder(h, "crow-docs");
    request(h, "add-folder", { project_id: id, folder: web });
    request(h, "add-folder", { project_id: id, folder: docs });
    expect((await request<{ roots: { name: string; path: string; kind: string }[] }>(h, "list-roots", { project_id: id })).roots)
        .toEqual([
            { name: "crow-web", path: web, kind: "folder" },
            { name: "crow-docs", path: docs, kind: "folder" },
            { name: "files", path: filesRoot, kind: "files" },
        ]);
    expect((await failureAsync(() => request(h, "list-roots", { project_id: "bad id" }))).status).toBe(400);
    expect((await failureAsync(() => request(h, "list-roots", { project_id: "proj_00000000000000000000000000" }))).status)
        .toBe(404);
});

test("@core projects: list-files walks a project folder one level at a time", async () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const web = existingFolder(h, "crow-web");
    mkdirSync(join(web, "src"));
    writeFileSync(join(web, "src", "main.ts"), "main");
    writeFileSync(join(web, "plan.md"), "plan");
    mkdirSync(join(web, "empty"));
    request(h, "add-folder", { project_id: id, folder: web });

    const top = await request<{ folder: string; root: string; files: { name: string; kind: string }[]; total: number }>(
        h, "list-files", { project_id: id, folder: web },
    );
    expect(top.folder).toBe(web);
    expect(top.root).toBe(web);
    expect(top.total).toBe(3);
    expect(top.files.map((entry) => [entry.name, entry.kind]).sort())
        .toEqual([["empty", "folder"], ["plan.md", "file"], ["src", "folder"]]);

    const inner = await request<{ folder: string; root: string; files: { name: string }[]; total: number }>(
        h, "list-files", { project_id: id, folder: join(web, "src") },
    );
    expect(inner.folder).toBe(join(web, "src"));
    expect(inner.root).toBe(web);
    expect(inner.files.map((entry) => entry.name)).toEqual(["main.ts"]);

    const empty = await request<{ folder: string; root: string; files: unknown[]; total: number; next_cursor: unknown; truncated: boolean }>(
        h, "list-files", { project_id: id, folder: join(web, "empty") },
    );
    expect(empty).toEqual({ folder: join(web, "empty"), root: web, files: [], total: 0, next_cursor: null, truncated: false });
});

test.skipIf(process.platform === "win32")("@core projects: symlinks leaving a root are skipped and links inside are kept", async () => {
    const h = harness();
    const id = create(h, "Crow chart");
    const web = existingFolder(h, "crow-web");
    const outside = existingFolder(h, "crow-outside");
    writeFileSync(join(outside, "secret.md"), "secret");
    writeFileSync(join(web, "inside.md"), "inside");
    mkdirSync(join(web, "inside-dir"));
    writeFileSync(join(web, "inside-dir", "inner.md"), "inner");
    symlinkSync(outside, join(web, "escape-dir"));
    symlinkSync(join(outside, "secret.md"), join(web, "escape-file.md"));
    symlinkSync(join(web, "inside-dir"), join(web, "inside-dir-link"));
    symlinkSync(join(web, "inside.md"), join(web, "inside-file-link.md"));
    request(h, "add-folder", { project_id: id, folder: web });

    const listed = await request<{ files: { name: string; kind: string }[] }>(
        h, "list-files", { project_id: id, folder: web, limit: 100 },
    );
    const names = listed.files.map((entry) => entry.name).sort();
    expect(names).toEqual(["inside-dir", "inside-dir-link", "inside-file-link.md", "inside.md"]);
    expect(names).not.toContain("escape-dir");
    expect(names).not.toContain("escape-file.md");

    expect((await failureAsync(() => request(h, "list-files", { project_id: id, folder: join(web, "escape-dir") }))).status)
        .toBe(400);
});

test("@core projects: the coordinator has fourteen project and artifact tools and the thread has no list", () => {
    expect(COORDINATOR_AGENT.name).toBe("coordinator");
    expect(COORDINATOR_AGENT.tools).toEqual([
        "start_thread",
        "message_thread",
        "read_thread",
        "thread_status",
        "close_thread",
        "read_description",
        "write_description",
        "read",
        "list",
        "grep",
        "artifact_write",
        "artifact_edit",
        "artifact_read",
        "artifact_comments",
    ]);
    expect(COORDINATOR_AGENT.skills).toEqual([]);
    expect(THREAD_AGENT.name).toBe("thread");
    expect(THREAD_AGENT.tools).toBeUndefined();
    expect(THREAD_AGENT.skills).toBeUndefined();
});

test("@core projects: update changes only given fields and does not bump an unchanged record", () => {
    const h = harness();
    const id = create(h, "  First title  ", "first ask");
    expect(request<ProjectRecord>(h, "get", { id }).title).toBe("First title");
    h.clock.now += 100;
    const updated = request<{ id: string; title: string; ask: string; updated_at: number }>(h, "update", {
        id,
        title: "Second title",
    });
    expect(updated).toEqual({ id, title: "Second title", ask: "first ask", updated_at: h.clock.now });
    h.clock.now += 100;
    expect(request<{ updated_at: number }>(h, "update", { id, title: "Second title" }).updated_at)
        .toBe(updated.updated_at);
    h.clock.now += 100;
    expect(request<{ updated_at: number }>(h, "update", { id, ask: "another ask" }).updated_at)
        .toBe(h.clock.now);
    expect(failure(() => request(h, "update", { id })).status).toBe(400);
    expect(failure(() => request(h, "update", { id, title: "   " })).status).toBe(400);
});

test("@core projects: list pages by update time and filters title and ask", () => {
    const h = harness();
    const first = create(h, "Crow chart", "where the buttons went");
    h.clock.now += 10;
    const second = create(h, "Shiny map", "sail north");
    h.clock.now += 10;
    const third = create(h, "Quiet harbor", "nothing to see");
    h.clock.now += 10;
    request(h, "update", { id: first, ask: "a newer ask" });

    const all = request<{ projects: ProjectSummary[]; next_cursor: unknown; total: number }>(h, "list", {});
    expect(all.projects.map((project) => project.id)).toEqual([first, third, second]);
    expect(all.total).toBe(3);
    expect(all.next_cursor).toBeNull();
    expect(all.projects[0]).toEqual({
        id: first,
        title: "Crow chart",
        created_at: 1_765_000_000_000,
        updated_at: 1_765_000_000_030,
        session_count: 0,
        coordinator_count: 0,
    });

    expect(request<{ total: number }>(h, "list", { query: "CROW" }).total).toBe(1);
    expect(request<{ total: number }>(h, "list", { query: "north" }).total).toBe(1);
    expect(request<{ total: number }>(h, "list", { query: "no such text" }).total).toBe(0);

    const page = request<{ projects: ProjectSummary[]; next_cursor: { updated_at: number; id: string } | null; total: number }>(
        h, "list", { limit: 1 },
    );
    expect(page.projects.map((project) => project.id)).toEqual([first]);
    expect(page.total).toBe(3);
    expect(page.next_cursor).toEqual({ updated_at: 1_765_000_000_030, id: first });
    const secondPage = request<{ projects: ProjectSummary[]; next_cursor: unknown }>(h, "list", {
        limit: 2,
        cursor: page.next_cursor,
    });
    expect(secondPage.projects.map((project) => project.id)).toEqual([third, second]);
    expect(secondPage.next_cursor).toBeNull();
    expect(failure(() => request(h, "list", { limit: 0 })).status).toBe(400);
    expect(failure(() => request(h, "list", { limit: "2" })).status).toBe(400);
    expect(failure(() => request(h, "list", { query: "x".repeat(201) })).status).toBe(400);
});

test("@core projects: list carries session ids and roles only when asked", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");

    const plain = request<{ projects: ProjectSummary[] }>(h, "list", {});
    expect(plain.projects[0]?.sessions).toBeUndefined();
    const off = request<{ projects: ProjectSummary[] }>(h, "list", { sessions: false });
    expect(off.projects[0]?.sessions).toBeUndefined();
    const withSessions = request<{ projects: ProjectSummary[] }>(h, "list", { sessions: true });
    expect(withSessions.projects[0]?.sessions).toEqual([
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-1", role: "thread" },
    ]);
    expect(failure(() => request(h, "list", { sessions: "yes" })).status).toBe(400);
});

test("@core projects: list clamps a page to one hundred", () => {
    const h = harness();
    for (let index = 0; index < 101; index += 1) {
        create(h, `Project ${index}`);
        h.clock.now += 1;
    }
    const page = request<{ projects: ProjectSummary[]; next_cursor: unknown; total: number }>(h, "list", {
        limit: 1_000,
    });
    expect(page.projects).toHaveLength(100);
    expect(page.total).toBe(101);
    expect(page.next_cursor).not.toBeNull();
});

test("@core projects: owned-sessions lists threads and the first coordinator in request order", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "coordinator-2", "coordinator");
    addSession(h, id, "thread-1");
    const other = create(h, "Heron project");
    addSession(h, other, "thread-2");

    const result = request<{ owned: string[]; coordinators: string[] }>(h, "owned-sessions", {
        session_ids: ["thread-2", "free-1", "coordinator-2", "thread-1", "thread-1", "coordinator-1"],
    });
    expect(result.owned).toEqual(["thread-2", "thread-1", "coordinator-1"]);
    expect(result.coordinators).toEqual(["coordinator-2", "coordinator-1"]);
    expect(request<{ owned: string[] }>(h, "owned-sessions", { session_ids: [] }).owned).toEqual([]);
});

test("@core projects: owned-sessions within keeps only the most recently updated projects", () => {
    const h = harness();
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
        ids.push(create(h, `Project ${index}`));
        addSession(h, ids[index]!, `thread-${index}`);
        h.clock.now += 1_000;
    }
    const ask = { session_ids: ["thread-0", "thread-1", "thread-2"] };
    expect(request<{ owned: string[] }>(h, "owned-sessions", ask).owned).toEqual(["thread-0", "thread-1", "thread-2"]);
    expect(request<{ owned: string[] }>(h, "owned-sessions", { ...ask, within: 3 }).owned).toEqual(["thread-0", "thread-1", "thread-2"]);
    expect(request<{ owned: string[] }>(h, "owned-sessions", { ...ask, within: 2 }).owned).toEqual(["thread-1", "thread-2"]);
    expect(request<{ owned: string[] }>(h, "owned-sessions", { ...ask, within: 1 }).owned).toEqual(["thread-2"]);
});

test("@core projects: owned-sessions names coordinators of projects older than within", () => {
    const h = harness();
    const old = create(h, "Crow project");
    addSession(h, old, "coordinator-1", "coordinator");
    h.clock.now += 1_000;
    addSession(h, create(h, "Heron project"), "thread-1");
    expect(request<unknown>(h, "owned-sessions", { session_ids: ["coordinator-1", "thread-1"], within: 1 }))
        .toEqual({ owned: ["thread-1"], coordinators: ["coordinator-1"] });
});

test("@core projects: owned-sessions follows a session added after the first answer", () => {
    const h = harness();
    const id = create(h, "Crow project");
    expect(request<{ owned: string[] }>(h, "owned-sessions", { session_ids: ["thread-1"] }).owned).toEqual([]);
    addSession(h, id, "thread-1");
    expect(request<{ owned: string[] }>(h, "owned-sessions", { session_ids: ["thread-1"] }).owned).toEqual(["thread-1"]);
});

test("@core projects: owned-sessions refuses more than one hundred ids, bad ids and a bad within", () => {
    const h = harness();
    const many = Array.from({ length: 101 }, (_, index) => `session-${index}`);
    expect(failure(() => request(h, "owned-sessions", { session_ids: many })).status).toBe(400);
    expect(request<{ owned: string[] }>(h, "owned-sessions", { session_ids: many.slice(0, 100) }).owned).toEqual([]);
    expect(failure(() => request(h, "owned-sessions", {})).status).toBe(400);
    expect(failure(() => request(h, "owned-sessions", { session_ids: "thread-1" })).status).toBe(400);
    expect(failure(() => request(h, "owned-sessions", { session_ids: [1] })).status).toBe(400);
    expect(failure(() => request(h, "owned-sessions", { session_ids: ["a b"] })).status).toBe(400);
    for (const within of [0, -1, 1.5, 1_001, "2"]) {
        expect(failure(() => request(h, "owned-sessions", { session_ids: ["a"], within })).status).toBe(400);
    }
});

test("@core projects: sessions keep roles, limits and thread plans", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const coordinator = addSession(h, id, "coordinator-1", "coordinator");
    expect(coordinator).toMatchObject({ id: "coordinator-1", role: "coordinator", values: {} });
    expect(typeof coordinator.added_at).toBe("number");
    const thread = addSession(h, id, "thread-1");
    expect(thread).toMatchObject({ id: "thread-1", role: "thread", values: {} });
    expect(typeof thread.added_at).toBe("number");
    addSession(h, id, "coordinator-2", "coordinator");
    expect(existsSync(join(h.root, id, "threads", "coordinator-1"))).toBe(false);
    expect(readFileSync(join(h.root, id, "threads", "thread-1", "plan.md"), "utf8")).toBe(PLAN_TEXT);
    expect(request<ProjectRecord>(h, "get", { id }).sessions.map((session) => session.role))
        .toEqual(["coordinator", "thread", "coordinator"]);

    const other = create(h, "Other project");
    expect(failure(() => addSession(h, other, "thread-1")).status).toBe(409);
    expect(failure(() => addSession(h, other, "thread-1")).message).toContain(id);
    expect(failure(() => addSession(h, id, "thread-1")).status).toBe(409);

    for (let index = 3; index < 100; index += 1) addSession(h, id, `thread-${index}`);
    expect(failure(() => addSession(h, id, "thread-100")).status).toBe(409);
    expect(failure(() => request(h, "add-session", {
        project_id: id,
        session_id: "new-session",
        role: "owner",
    })).status).toBe(400);
    expect(failure(() => addSession(h, id, "bad session id")).status).toBe(400);
});

test("@core projects: a thread report stores its status, summary and time", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");
    const at = h.clock.now;
    expect(reportThread(h, id, "thread-1", "ready_for_review", "  The API and\n tests are done.  "))
        .toEqual({
            report: {
                status: "ready_for_review",
                summary: "The API and tests are done.",
                reported_at: at,
            },
            updated_at: at,
        });
    const record = request<ProjectRecord>(h, "get", { id });
    expect(record.updated_at).toBe(at);
    expect(record.sessions.find((session) => session.id === "thread-1")).toMatchObject({
        status: "ready_for_review",
        summary: "The API and tests are done.",
        reported_at: at,
    });
    expect(record.sessions.find((session) => session.id === "coordinator-1")).not.toHaveProperty("status");
    expect(JSON.parse(readFileSync(join(h.root, id, "project.json"), "utf8")))
        .toMatchObject({ sessions: [{ id: "coordinator-1" }, { id: "thread-1", status: "ready_for_review" }] });

    h.clock.now += 100;
    expect(reportThread(h, id, "thread-1", "needs_you", "Which token should the client use?"))
        .toEqual({
            report: {
                status: "needs_you",
                summary: "Which token should the client use?",
                reported_at: h.clock.now,
            },
            updated_at: h.clock.now,
        });
    expect(request<ProjectRecord>(h, "get", { id }).sessions.find((session) => session.id === "thread-1"))
        .toMatchObject({ status: "needs_you", summary: "Which token should the client use?", reported_at: h.clock.now });

    for (const [status, summary] of [
        ["done", "a".repeat(200)],
        ["working", "x".repeat(1)],
    ] as const) {
        expect(reportThread(h, id, "thread-1", status, summary).report.status).toBe(status);
    }
});

test("@core projects: a thread report refuses bad roles, ids, statuses and summaries", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");
    const before = request<ProjectRecord>(h, "get", { id });

    const role = failure(() => reportThread(h, id, "coordinator-1", "done", "finished"));
    expect(role.status).toBe(400);
    expect(role.message).toContain("is not a thread");
    expect(failure(() => reportThread(h, id, "missing-thread", "done", "finished")).status).toBe(404);
    for (const status of ["blocked", "DONE", "", 1, null]) {
        expect(failure(() => reportThread(h, id, "thread-1", status as string, "finished")).status).toBe(400);
    }
    for (const summary of ["", "   ", "\n\t", "a".repeat(201), 1, null]) {
        expect(failure(() => reportThread(h, id, "thread-1", "done", summary as string)).status).toBe(400);
    }
    expect(request<ProjectRecord>(h, "get", { id })).toEqual(before);
});

test("@core projects: a report survives a store reopen", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    const at = h.clock.now;
    reportThread(h, id, "thread-1", "working", "Reading the record store.");
    h.runtime.dispose();

    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now + 1_000 });
    const runtime = { ...h, runtime: reopened };
    expect(request<ProjectRecord>(runtime, "get", { id }).sessions[0]).toMatchObject({
        status: "working",
        summary: "Reading the record store.",
        reported_at: at,
    });
    reopened.dispose();
});

test("@core projects: mark-thread-read and set-thread-resolved set per-thread fields", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    addSession(h, id, "coordinator-1", "coordinator");
    const created = request<ProjectRecord>(h, "get", { id });

    const first = request<{ read_at: number; updated_at: number }>(h, "mark-thread-read", {
        project_id: id,
        session_id: "thread-1",
    });
    expect(first).toEqual({ read_at: h.clock.now, updated_at: created.updated_at });
    expect(request<ProjectRecord>(h, "get", { id }).updated_at).toBe(created.updated_at);

    h.clock.now += 100;
    expect(request<{ read_at: number }>(h, "mark-thread-read", {
        project_id: id,
        session_id: "thread-1",
    }).read_at).toBe(h.clock.now);
    const readLater = request<{ read_at: number }>(h, "mark-thread-read", {
        project_id: id,
        session_id: "thread-1",
    }).read_at;
    expect(readLater).toBe(h.clock.now);

    h.clock.now += 100;
    const resolved = request<{ resolved: boolean; updated_at: number }>(h, "set-thread-resolved", {
        project_id: id,
        session_id: "thread-1",
        resolved: true,
    });
    expect(resolved).toEqual({ resolved: true, updated_at: h.clock.now });
    h.clock.now += 100;
    expect(request<{ updated_at: number }>(h, "set-thread-resolved", {
        project_id: id,
        session_id: "thread-1",
        resolved: true,
    }).updated_at).toBe(resolved.updated_at);
    expect(request<{ resolved: boolean }>(h, "set-thread-resolved", {
        project_id: id,
        session_id: "thread-1",
        resolved: false,
    }).resolved).toBe(false);

    expect(request<ProjectRecord>(h, "get", { id }).sessions.find((session) => session.id === "thread-1"))
        .toMatchObject({ read_at: readLater, resolved: false });
    expect(failure(() => request(h, "mark-thread-read", {
        project_id: id,
        session_id: "coordinator-1",
    })).status).toBe(400);
    expect(failure(() => request(h, "mark-thread-read", {
        project_id: id,
        session_id: "missing",
    })).status).toBe(404);
    for (const resolved of ["yes", 1, null]) {
        expect(failure(() => request(h, "set-thread-resolved", {
            project_id: id,
            session_id: "thread-1",
            resolved,
        })).status).toBe(400);
    }

    h.runtime.dispose();
    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now });
    const runtime = { ...h, runtime: reopened };
    expect(request<ProjectRecord>(runtime, "get", { id }).sessions.find((session) => session.id === "thread-1"))
        .toMatchObject({ read_at: readLater, resolved: false });
    reopened.dispose();
});

test("@core projects: a list leaves report fields on the record only", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    reportThread(h, id, "thread-1", "done", "Finished.");
    expect(request<ProjectRecord>(h, "get", { id }).sessions[0]).toMatchObject({ status: "done", resolved: true });
    const listed = request<{ projects: ProjectSummary[] }>(h, "list", { sessions: true });
    expect(listed.projects[0]?.sessions).toEqual([{ id: "thread-1", role: "thread" }]);
});

test("@core projects: a done report resolves the thread and other statuses do not", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    for (const status of ["working", "needs_you", "ready_for_review"]) {
        reportThread(h, id, "thread-1", status, "Not finished.");
        expect(request<ProjectRecord>(h, "get", { id }).sessions[0]?.resolved).toBeUndefined();
    }
    h.clock.now += 100;
    reportThread(h, id, "thread-1", "done", "Finished.");
    expect(request<ProjectRecord>(h, "get", { id }).sessions[0]).toMatchObject({ status: "done", resolved: true });
});

test("@core projects: a turn start reopens a resolved thread once", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    addSession(h, id, "coordinator-1", "coordinator");
    reportThread(h, id, "thread-1", "done", "Finished.");
    await until(() => resolvedIndex(h).includes("thread-1 "));
    const resolvedAt = request<ProjectRecord>(h, "get", { id }).updated_at;

    h.clock.now += 100;
    expect(h.runtime.reopenThreadForSession("thread-1")).toBe(true);
    const reopened = request<ProjectRecord>(h, "get", { id });
    expect(reopened.sessions[0]).toMatchObject({ resolved: false });
    expect(reopened.updated_at).toBe(h.clock.now);
    expect(reopened.updated_at).toBeGreaterThan(resolvedAt);

    expect(h.runtime.reopenThreadForSession("thread-1")).toBe(false);
    expect(h.runtime.reopenThreadForSession("coordinator-1")).toBe(false);
    expect(h.runtime.reopenThreadForSession("missing-thread")).toBe(false);
    expect(h.runtime.reopenThreadForSession("bad id")).toBe(false);
});

test("@core projects: the pre-turn hook reopens the resolved thread a turn starts in", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    addSession(h, id, "coordinator-1", "coordinator");
    reportThread(h, id, "thread-1", "done", "Finished.");
    await until(() => resolvedIndex(h).includes("thread-1 "));
    const hook = reopenOnTurnStart(h.runtime);
    const turn = (sessionId?: string) => ({
        type: "pre_turn" as const,
        ...(sessionId === undefined ? {} : { sessionId }),
        workspace: "/tmp/crow",
        prompt: "Carry on.",
        model: "test-model",
        tools: [],
        arrivedDuringTurn: false,
        spawned: false,
    });

    expect(hook(turn("coordinator-1"))).toEqual({ power: "observe" });
    expect(request<ProjectRecord>(h, "get", { id }).sessions[0]?.resolved).toBe(true);
    expect(hook(turn("thread-1"))).toEqual({ power: "observe" });
    expect(request<ProjectRecord>(h, "get", { id }).sessions[0]?.resolved).toBe(false);
    expect(hook(turn())).toEqual({ power: "observe" });
});

test("@core projects: a resolved thread's first turn after a restart reopens from the index", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    reportThread(h, id, "thread-1", "done", "Finished.");
    await until(() => resolvedIndex(h).includes("thread-1 "));
    h.runtime.dispose();

    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now });
    const runtime = { ...h, runtime: reopened };
    // The index loads in one small read, so the first turn reopens in the same call.
    expect(reopened.reopenThreadForSession("thread-1")).toBe(true);
    expect(request<ProjectRecord>(runtime, "get", { id }).sessions[0]?.resolved).toBe(false);
    expect(resolvedIndex(h)).not.toContain("thread-1 ");
    reopened.dispose();
});

test("@core projects: a resolve whose record write fails after the commit keeps its index entry", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    addSession(h, id, "thread-2");
    // One resolve makes the index ready and on disk, so the next entry is written inline.
    request(h, "set-thread-resolved", { project_id: id, session_id: "thread-2", resolved: true });
    await until(() => resolvedIndex(h).includes("thread-2 "));
    // The token write runs after project.json commits, so a directory there fails the call after the record landed.
    rmSync(join(h.root, "index.token"), { force: true });
    mkdirSync(join(h.root, "index.token"));

    expect(() => request(h, "set-thread-resolved", { project_id: id, session_id: "thread-1", resolved: true })).toThrow();
    expect(request<ProjectRecord>(h, "get", { id }).sessions[0]).toMatchObject({ resolved: true });
    expect(resolvedIndex(h)).toContain(`thread-1 ${id}`);
    expect(resolvedIndex(h)).toContain(`thread-2 ${id}`);
});

test("@core projects: a report that lands during the index rebuild is not undone by a queued reopen", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    request(h, "set-thread-resolved", { project_id: id, session_id: "thread-1", resolved: true });
    await until(() => resolvedIndex(h).includes("thread-1 "));
    h.runtime.dispose();
    rmSync(indexPath(h), { force: true });

    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now });
    const runtime = { ...h, runtime: reopened };
    // The rebuild runs off the turn path, so this turn queues and the done report below beats the drain.
    expect(reopened.reopenThreadForSession("thread-1")).toBe(false);
    h.clock.now += 100;
    reportThread(runtime, id, "thread-1", "done", "Finished.");
    await until(() => resolvedIndex(h).includes("thread-1 "));
    expect(request<ProjectRecord>(runtime, "get", { id }).sessions[0]).toMatchObject({ resolved: true });
    reopened.dispose();
});

test("@core projects: a resolve writes the index and a reopen clears the entry", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    addSession(h, id, "thread-2");
    reportThread(h, id, "thread-1", "done", "Finished.");
    // The first write starts the rebuild; both entries must survive it.
    await until(() => resolvedIndex(h).includes("thread-1 "));
    expect(resolvedIndex(h)).toContain(`thread-1 ${id}`);

    request(h, "set-thread-resolved", { project_id: id, session_id: "thread-2", resolved: true });
    expect(resolvedIndex(h)).toContain(`thread-2 ${id}`);
    expect(resolvedIndex(h)).toContain(`thread-1 ${id}`);

    expect(h.runtime.reopenThreadForSession("thread-1")).toBe(true);
    expect(resolvedIndex(h)).toContain(`thread-2 ${id}`);
    expect(resolvedIndex(h)).not.toContain("thread-1 ");
});

test("@core projects: a missing index rebuilds from records and reopens a waiting turn", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    reportThread(h, id, "thread-1", "done", "Finished.");
    await until(() => existsSync(indexPath(h)));
    h.runtime.dispose();
    rmSync(indexPath(h));

    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now });
    const runtime = { ...h, runtime: reopened };
    // No index means a scan of every record, which yields between slices.
    expect(reopened.reopenThreadForSession("thread-1")).toBe(false);
    expect(request<ProjectRecord>(runtime, "get", { id }).sessions[0]?.resolved).toBe(true);
    await until(() => request<ProjectRecord>(runtime, "get", { id }).sessions[0]?.resolved === false);
    expect(resolvedIndex(h)).not.toContain("thread-1 ");
    reopened.dispose();
});

test("@core projects: a corrupt index rebuilds from records", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    reportThread(h, id, "thread-1", "done", "Finished.");
    await until(() => resolvedIndex(h).includes("thread-1 "));
    h.runtime.dispose();
    writeFileSync(indexPath(h), "v1\nnot a pair\n");

    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now });
    const runtime = { ...h, runtime: reopened };
    expect(reopened.reopenThreadForSession("thread-2")).toBe(false);
    await until(() => resolvedIndex(h).includes("thread-1 "));
    expect(reopened.reopenThreadForSession("thread-1")).toBe(true);
    expect(request<ProjectRecord>(runtime, "get", { id }).sessions[0]?.resolved).toBe(false);
    reopened.dispose();
});

test("@core projects: an index entry the record no longer backs is dropped", async () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    reportThread(h, id, "thread-1", "done", "Finished.");
    await until(() => resolvedIndex(h).includes("thread-1 "));
    h.runtime.dispose();

    const path = join(h.root, id, "project.json");
    const record = JSON.parse(readFileSync(path, "utf8")) as ProjectRecord;
    const sessions = record.sessions.map((session) => ({ ...session, resolved: false }));
    writeFileSync(path, `${JSON.stringify({ ...record, sessions }, null, 2)}\n`);

    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now });
    expect(reopened.reopenThreadForSession("thread-1")).toBe(false);
    expect(resolvedIndex(h)).not.toContain("thread-1 ");
    reopened.dispose();
});

test("@core projects: removing a thread or a project removes its index entries", async () => {
    const h = harness();
    const kept = create(h, "Crow project");
    const removed = create(h, "Heron project");
    addSession(h, kept, "thread-keep");
    addSession(h, removed, "thread-drop");
    addSession(h, removed, "thread-remove");
    reportThread(h, kept, "thread-keep", "done", "Finished.");
    reportThread(h, removed, "thread-drop", "done", "Finished.");
    reportThread(h, removed, "thread-remove", "done", "Finished.");
    await until(() => resolvedIndex(h).includes("thread-keep ")
        && resolvedIndex(h).includes("thread-drop ")
        && resolvedIndex(h).includes("thread-remove "));
    request(h, "list", {});

    request(h, "remove-session", { project_id: removed, session_id: "thread-remove" });
    expect(resolvedIndex(h)).not.toContain("thread-remove ");

    rmSync(join(h.root, removed), { recursive: true, force: true });
    request(h, "list", {});
    expect(resolvedIndex(h)).not.toContain("thread-drop ");
    expect(resolvedIndex(h)).toContain(`thread-keep ${kept}`);
});

test("@core projects: removing a coordinator keeps its other sessions and the project", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");
    addSession(h, id, "thread-2");
    request(h, "remove-session", { project_id: id, session_id: "coordinator-1" });
    expect(request<ProjectRecord>(h, "get", { id }).sessions.map((session) => session.id))
        .toEqual(["thread-1", "thread-2"]);
    expect(request<{ projects: ProjectSummary[] }>(h, "list", {}).projects.map((project) => project.id))
        .toContain(id);
});

test("@core projects: the record decoder refuses malformed thread report fields", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    const path = join(h.root, id, "project.json");
    const base = JSON.parse(readFileSync(path, "utf8")) as ProjectRecord;
    const thread = base.sessions[0]!;
    const write = (session: Record<string, unknown>): void => {
        writeFileSync(path, `${JSON.stringify({ ...base, sessions: [session] }, null, 2)}\n`);
    };

    write({ ...thread, status: "done", summary: "finished", reported_at: 1 });
    expect(request<ProjectRecord>(h, "get", { id }).sessions[0]).toMatchObject({
        status: "done",
        summary: "finished",
        reported_at: 1,
    });
    write({ ...thread, read_at: 2, resolved: true });
    expect(request<ProjectRecord>(h, "get", { id }).sessions[0]).toMatchObject({ read_at: 2, resolved: true });

    for (const broken of [
        { status: "done" },
        { status: "done", summary: "finished" },
        { summary: "finished", reported_at: 1 },
        { status: "blocked", summary: "finished", reported_at: 1 },
        { status: "done", summary: "", reported_at: 1 },
        { status: "done", summary: "a".repeat(201), reported_at: 1 },
        { status: "done", summary: "finished", reported_at: "now" },
        { read_at: "now" },
        { resolved: "yes" },
    ]) {
        write({ ...thread, ...broken });
        expect(failure(() => request(h, "get", { id })).status).toBe(409);
    }

    write({ ...thread, role: "coordinator", status: "done", summary: "finished", reported_at: 1 });
    expect(failure(() => request(h, "get", { id })).status).toBe(409);
    write({ ...thread, role: "coordinator", read_at: 1 });
    expect(failure(() => request(h, "get", { id })).status).toBe(409);
});

test("@core projects: removing a session keeps its thread plan", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    const plan = join(h.root, id, "threads", "thread-1", "plan.md");
    writeFileSync(plan, "# Thread plan\n\n## Open questions\n\n- keep me\n");
    const removed = request<{ removed: true; updated_at: number }>(h, "remove-session", {
        project_id: id,
        session_id: "thread-1",
    });
    expect(removed).toEqual({ removed: true, updated_at: h.clock.now });
    expect(request<ProjectRecord>(h, "get", { id }).sessions).toEqual([]);
    expect(request<{ project: null }>(h, "for-session", { session_id: "thread-1" })).toEqual({ project: null });
    expect(readFileSync(plan, "utf8")).toContain("keep me");
    expect(failure(() => request(h, "remove-session", { project_id: id, session_id: "thread-1" })).status)
        .toBe(404);
    addSession(h, id, "thread-1");
    expect(readFileSync(plan, "utf8")).toContain("keep me");
});

test("@core projects: values overwrite in place and null removes a key", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "session-1", "coordinator");
    const at = h.clock.now;
    const first = request<{ values: Values; updated_at: number }>(h, "set-values", {
        project_id: id,
        set: {
            mood: { value: "calm", by: "activmem" },
            count: { value: 3, by: "activmem" },
            ready: { value: true, by: "activmem" },
            route: { value: ["north", "east"], by: "activmem" },
            shape: { value: { kind: "circle" }, by: "activmem" },
        },
    });
    expect(first.values).toEqual({
        mood: { value: "calm", by: "activmem", at },
        count: { value: 3, by: "activmem", at },
        ready: { value: true, by: "activmem", at },
        route: { value: ["north", "east"], by: "activmem", at },
        shape: { value: { kind: "circle" }, by: "activmem", at },
    });
    expect(first.updated_at).toBe(at);
    h.clock.now += 100;
    const overwritten = request<{ values: Values; updated_at: number }>(h, "set-values", {
        project_id: id,
        set: { mood: { value: "stormy", by: "activmem" } },
    });
    expect(overwritten.values.mood).toEqual({ value: "stormy", by: "activmem", at: h.clock.now });
    expect(overwritten.updated_at).toBe(h.clock.now);
    h.clock.now += 100;
    expect(request<{ updated_at: number }>(h, "set-values", {
        project_id: id,
        set: { mood: { value: "stormy", by: "activmem" } },
    }).updated_at).toBe(overwritten.updated_at);
    h.clock.now += 100;
    expect(request<{ updated_at: number }>(h, "set-values", {
        project_id: id,
        set: { constructor: { value: null, by: "activmem" } },
    }).updated_at).toBe(overwritten.updated_at);
    h.clock.now += 100;
    const removed = request<{ values: Values; updated_at: number }>(h, "set-values", {
        project_id: id,
        set: { mood: { value: null, by: "activmem" } },
    });
    expect(removed.values.mood).toBeUndefined();
    expect(removed.updated_at).toBe(h.clock.now);
    expect(request<{ values: Values }>(h, "set-values", {
        project_id: id,
        session_id: "session-1",
        set: { up_to: { value: "2 of 4", by: "activmem" } },
    }).values).toEqual({ up_to: { value: "2 of 4", by: "activmem", at: h.clock.now } });
    expect(request<ProjectRecord>(h, "get", { id }).values.mood).toBeUndefined();
    expect(failure(() => request(h, "set-values", {
        project_id: id,
        session_id: "missing",
        set: {},
    })).status).toBe(404);
    expect(failure(() => request(h, "set-values", {
        project_id: id,
        set: { Mood: { value: "x", by: "test" } },
    })).status).toBe(400);
});

test("@core projects: value keys, sizes and the record cap refuse without a write", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "session-1");

    const longKey = "a".repeat(64);
    expect(setValues(h, id, { [longKey]: 1 }).values[longKey]).toBeDefined();
    expect(failure(() => setValues(h, id, { ["b".repeat(65)]: 1 })).status).toBe(400);
    expect(failure(() => setValues(h, id, { Bad_Key: 1 })).status).toBe(400);
    expect(failure(() => request(h, "set-values", {
        project_id: id,
        set: { new_key: { value: 1, by: "" } },
    })).status).toBe(400);
    expect(failure(() => request(h, "set-values", {
        project_id: id,
        set: { new_key: { value: 1, by: "b".repeat(129) } },
    })).status).toBe(400);

    const exact = "a".repeat(16_382);
    expect(Buffer.byteLength(JSON.stringify(exact), "utf8")).toBe(16_384);
    expect(setValues(h, id, { exact }).values.exact).toBeDefined();
    const before = request<ProjectRecord>(h, "get", { id });
    const tooBig = "a".repeat(16_383);
    expect(failure(() => setValues(h, id, { too_big: tooBig })).status).toBe(413);
    const after = request<ProjectRecord>(h, "get", { id });
    expect(after.values.too_big).toBeUndefined();
    expect(after.updated_at).toBe(before.updated_at);

    for (let index = 0; index < 62; index += 1) {
        setValues(h, id, { [`key_${index}`]: index });
    }
    expect(Object.keys(request<ProjectRecord>(h, "get", { id }).values)).toHaveLength(64);
    expect(failure(() => setValues(h, id, { extra: 1 })).status).toBe(409);
    expect(setValues(h, id, { key_0: "still writable" }).values.key_0!.value).toBe("still writable");
    setValues(h, id, { key_0: null });
    expect(setValues(h, id, { replacement: 1 }).values.replacement).toBeDefined();

    addSession(h, id, "session-2");
    for (let index = 0; index < 64; index += 1) {
        setValues(h, id, { [`bulk_${index}`]: exact }, "session-1");
    }
    let refusedAt = -1;
    for (let index = 0; index < 64; index += 1) {
        try {
            setValues(h, id, { [`bulk_${index}`]: exact }, "session-2");
        } catch (error) {
            expect(error).toBeInstanceOf(ProjectRefusal);
            expect((error as ProjectRefusal).status).toBe(413);
            refusedAt = index;
            break;
        }
    }
    expect(refusedAt).toBeGreaterThan(0);
    const record = request<ProjectRecord>(h, "get", { id });
    expect(record.sessions[1]!.values[`bulk_${refusedAt}`]).toBeUndefined();
});

test("@core projects: for-session returns the folder and plan path by role", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");
    expect(request<SessionPlan>(h, "for-session", { session_id: "coordinator-1" })).toEqual({
        project: {
            id,
            title: "Crow project",
            role: "coordinator",
            folder: join(h.root, id),
            files: join(h.root, id, "files"),
            folders: [],
            plan_path: join(h.root, id, "plan.md"),
        },
    });
    expect(request<SessionPlan>(h, "for-session", { session_id: "thread-1" })).toEqual({
        project: {
            id,
            title: "Crow project",
            role: "thread",
            folder: join(h.root, id),
            files: join(h.root, id, "files"),
            folders: [],
            plan_path: join(h.root, id, "threads", "thread-1", "plan.md"),
        },
    });
    expect(failure(() => request(h, "for-session", { session_id: "../escape" })).status).toBe(400);
    expect(failure(() => request(h, "get", { id: "proj_../../escape" })).status).toBe(400);
});

test("@core projects: a reopened store keeps records, sessions and plans", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");
    setValues(h, id, { mood: "calm" }, "thread-1");
    setDescription(h, id, "## Goals\n\nkeep the crow on course\n", TEMPLATE_VERSION);
    writeFileSync(join(h.root, id, "plan.md"), "# Plan\n\n## Open questions\n\n- keep\n");
    h.runtime.dispose();

    const reopened = openProjects(join(h.dir, "profile"), { now: () => h.clock.now + 1_000 });
    const runtime = { ...h, runtime: reopened };
    expect(request<ProjectRecord>(runtime, "get", { id }).title).toBe("Crow project");
    expect(getDescription(runtime, id)).toMatchObject({
        text: "## Goals\n\nkeep the crow on course\n",
        version: hash("## Goals\n\nkeep the crow on course\n"),
    });
    expect(request<{ total: number }>(runtime, "list", {}).total).toBe(1);
    expect(request<{ project: { id: string; role: string } | null }>(runtime, "for-session", {
        session_id: "thread-1",
    }).project?.id).toBe(id);
    h.clock.now += 100;
    request(runtime, "update", { id, title: "Renamed" });
    expect(readFileSync(join(h.root, id, "plan.md"), "utf8")).toContain("- keep");
    reopened.dispose();
});

test("@core projects: for-session follows a hand-edited record and its removal", () => {
    const h = harness();
    const first = create(h, "First project");
    const second = create(h, "Second project");
    const record = JSON.parse(readFileSync(join(h.root, second, "project.json"), "utf8")) as ProjectRecord;
    const edited: ProjectRecord = {
        ...record,
        sessions: [{ id: "hand-session", role: "thread", values: {} }],
    };
    writeFileSync(join(h.root, second, "project.json"), `${JSON.stringify(edited, null, 2)}\n`);
    expect(request<SessionPlan>(h, "for-session", { session_id: "hand-session" }).project?.id).toBe(second);
    const refused = failure(() => addSession(h, first, "hand-session"));
    expect(refused.status).toBe(409);
    expect(refused.message).toContain(second);
    rmSync(join(h.root, second), { recursive: true, force: true });
    expect(request<SessionPlan>(h, "for-session", { session_id: "hand-session" })).toEqual({ project: null });
});

test("@core projects: list skips a project whose stat fails and reads it again later", () => {
    const h = harness();
    const readable = create(h, "Readable project");
    const hidden = create(h, "Hidden project");
    const folder = join(h.root, hidden);
    chmodSync(folder, 0o000);
    try {
        const listed = request<{ projects: ProjectSummary[]; total: number }>(h, "list", {});
        expect(listed.projects.map((project) => project.id)).toEqual([readable]);
        expect(listed.total).toBe(1);
    } finally {
        chmodSync(folder, 0o700);
    }
    const again = request<{ projects: ProjectSummary[]; total: number }>(h, "list", {});
    expect(again.projects.map((project) => project.id).sort()).toEqual([readable, hidden].sort());
    expect(again.total).toBe(2);
});

test("@core projects: an unreadable record fails get and is skipped by list", () => {
    const h = harness();
    const broken = create(h, "Broken project");
    addSession(h, broken, "thread-1");
    const healthy = create(h, "Healthy project");
    writeFileSync(join(h.root, broken, "project.json"), "{not json");
    const error = failure(() => request(h, "get", { id: broken }));
    expect(error.status).toBe(409);
    expect(error.message).toContain(join(h.root, broken, "project.json"));
    const listed = request<{ projects: ProjectSummary[]; total: number }>(h, "list", {});
    expect(listed.projects.map((project) => project.id)).toEqual([healthy]);
    expect(listed.total).toBe(1);
    expect(request<{ project: null }>(h, "for-session", { session_id: "thread-1" })).toEqual({ project: null });
});

test("@core projects: for-session refreshes a cached non-member after local changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const projectId = store.create({ title: "Crow project" }).id;
    expect(store.forSession("thread-1").project).toBeNull();

    store.addSession({ projectId, sessionId: "thread-1", role: "thread" });
    expect(store.forSession("thread-1").project?.id).toBe(projectId);

    store.removeSession({ projectId, sessionId: "thread-1" });
    expect(store.forSession("thread-1").project).toBeNull();
    store.dispose();
});

test("@core projects: reading another project drops a cached non-membership", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const projectId = store.create({ title: "Crow project" }).id;
    const otherId = store.create({ title: "Other project" }).id;
    expect(store.forSession("hand-session").project).toBeNull();

    const path = join(profile, "projects", projectId, "project.json");
    const record = JSON.parse(readFileSync(path, "utf8")) as ProjectRecord;
    writeFileSync(path, `${JSON.stringify({
        ...record,
        sessions: [{ id: "hand-session", role: "thread", values: {} }],
    }, null, 2)}\n`);
    store.get(otherId);

    expect(store.forSession("hand-session").project?.id).toBe(projectId);
    store.dispose();
});

test("@core projects: reading a hand-edited record drops a cached non-membership", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const projectId = store.create({ title: "Crow project" }).id;
    expect(store.forSession("hand-session").project).toBeNull();

    const path = join(profile, "projects", projectId, "project.json");
    const record = JSON.parse(readFileSync(path, "utf8")) as ProjectRecord;
    writeFileSync(path, `${JSON.stringify({
        ...record,
        sessions: [{ id: "hand-session", role: "thread", values: {} }],
    }, null, 2)}\n`);
    store.get(projectId);

    expect(store.forSession("hand-session").project?.id).toBe(projectId);
    store.dispose();
});

test("@core projects: a corrupt read drops a cached non-membership for the restored record", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const projectId = store.create({ title: "Crow project" }).id;
    expect(store.forSession("hand-session").project).toBeNull();

    const path = join(profile, "projects", projectId, "project.json");
    const valid = readFileSync(path, "utf8");
    writeFileSync(path, "{not json");
    expect(() => store.get(projectId)).toThrow();
    writeFileSync(path, `${JSON.stringify({
        ...JSON.parse(valid) as ProjectRecord,
        sessions: [{ id: "hand-session", role: "thread", values: {} }],
    }, null, 2)}\n`);

    expect(store.forSession("hand-session").project?.id).toBe(projectId);
    store.dispose();
});

test("@core projects: a failed root touch still drops a cached non-membership", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const projectId = store.create({ title: "Crow project" }).id;
    expect(store.forSession("thread-1").project).toBeNull();

    const RealDate = globalThis.Date;
    globalThis.Date = new Proxy(RealDate, {
        construct(target, args) {
            if (args.length === 0) throw new Error("root touch failed");
            return Reflect.construct(target, args);
        },
    }) as DateConstructor;
    try {
        expect(() => store.addSession({ projectId, sessionId: "thread-1", role: "thread" }))
            .toThrow("root touch failed");
    } finally {
        globalThis.Date = RealDate;
    }

    expect(store.forSession("thread-1").project?.id).toBe(projectId);
    store.dispose();
});

test("@core projects: a write during a scan is seen by the next non-member lookup", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const writer = new ProjectStore(profile);
    const reader = new ProjectStore(profile);
    const projectId = writer.create({ title: "Crow project" }).id;
    expect(reader.forSession("late-session").project).toBeNull();
    writer.addSession({ projectId, sessionId: "seed-session", role: "thread" });

    let injected = false;
    const internals = reader as unknown as {
        setEntry: (record: ProjectRecord, mtimeMs: number, size: number) => void;
    };
    const original = internals.setEntry.bind(reader);
    internals.setEntry = (record, mtimeMs, size) => {
        original(record, mtimeMs, size);
        if (!injected) {
            injected = true;
            writer.addSession({ projectId, sessionId: "late-session", role: "thread" });
        }
    };
    reader.list({});
    expect(injected).toBe(true);

    expect(reader.forSession("late-session").project?.id).toBe(projectId);
    writer.dispose();
    reader.dispose();
});

test("@core projects: a failed root touch drops a cached non-membership for another record", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const projectId = store.create({ title: "Crow project" }).id;
    const otherId = store.create({ title: "Other project" }).id;
    expect(store.forSession("hand-session").project).toBeNull();

    const path = join(profile, "projects", projectId, "project.json");
    const record = JSON.parse(readFileSync(path, "utf8")) as ProjectRecord;
    writeFileSync(path, `${JSON.stringify({
        ...record,
        sessions: [{ id: "hand-session", role: "thread", values: {} }],
    }, null, 2)}\n`);

    const RealDate = globalThis.Date;
    globalThis.Date = new Proxy(RealDate, {
        construct(target, args) {
            if (args.length === 0) throw new Error("root touch failed");
            return Reflect.construct(target, args);
        },
    }) as DateConstructor;
    try {
        expect(() => store.update({ id: otherId, title: "Changed project" })).toThrow("root touch failed");
    } finally {
        globalThis.Date = RealDate;
    }

    expect(store.forSession("hand-session").project?.id).toBe(projectId);
    store.dispose();
});

test("@core projects: every record write changes the root token", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const store = new ProjectStore(profile);
    const projectId = store.create({ title: "Crow project" }).id;
    const tokenPath = join(profile, "projects", "index.token");
    const created = readFileSync(tokenPath, "utf8");

    store.addSession({ projectId, sessionId: "thread-1", role: "thread" });
    const added = readFileSync(tokenPath, "utf8");
    expect(added).not.toBe(created);

    store.update({ id: projectId, title: "Changed project" });
    const updated = readFileSync(tokenPath, "utf8");
    expect(updated).not.toBe(added);
    store.dispose();
});

test("@core projects: a hand edit seen only through the root stamp is caught", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const writer = new ProjectStore(profile);
    const projectId = writer.create({ title: "Crow project" }).id;
    const tokenPath = join(profile, "projects", "index.token");
    rmSync(tokenPath);

    const reader = new ProjectStore(profile);
    expect(reader.forSession("late-session").project).toBeNull();
    expect(existsSync(tokenPath)).toBe(false);

    const path = join(profile, "projects", projectId, "project.json");
    const record = JSON.parse(readFileSync(path, "utf8")) as ProjectRecord;
    writeFileSync(path, `${JSON.stringify({
        ...record,
        sessions: [{ id: "late-session", role: "thread", values: {} }],
    }, null, 2)}\n`);
    const touched = new Date(Date.now() + 5_000);
    utimesSync(join(profile, "projects"), touched, touched);

    expect(reader.forSession("late-session").project?.id).toBe(projectId);
    writer.dispose();
    reader.dispose();
});

test("@core projects: a token change refreshes a cached non-membership with an unchanged root stamp", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const writer = new ProjectStore(profile);
    const reader = new ProjectStore(profile);
    const projectId = writer.create({ title: "Crow project" }).id;
    expect(reader.forSession("late-session").project).toBeNull();

    const internals = reader as unknown as {
        rootCurrent: () => boolean;
        indexToken: string | undefined;
    };
    internals.rootCurrent = () => true;
    expect(internals.indexToken).toBeDefined();

    writer.addSession({ projectId, sessionId: "late-session", role: "thread" });

    expect(reader.forSession("late-session").project?.id).toBe(projectId);
    writer.dispose();
    reader.dispose();
});

test("@core projects: a write during a scan changes the cached token under a coarse root stamp", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const writer = new ProjectStore(profile);
    const reader = new ProjectStore(profile);
    const projectId = writer.create({ title: "Crow project" }).id;
    expect(reader.forSession("late-session").project).toBeNull();
    writer.addSession({ projectId, sessionId: "seed-session", role: "thread" });

    let injected = false;
    const internals = reader as unknown as {
        setEntry: (record: ProjectRecord, mtimeMs: number, size: number) => void;
        rootCurrent: () => boolean;
    };
    internals.rootCurrent = () => true;
    const original = internals.setEntry.bind(reader);
    internals.setEntry = (record, mtimeMs, size) => {
        original(record, mtimeMs, size);
        if (!injected) {
            injected = true;
            writer.addSession({ projectId, sessionId: "late-session", role: "thread" });
        }
    };
    reader.list({});
    expect(injected).toBe(true);

    expect(reader.forSession("late-session").project?.id).toBe(projectId);
    writer.dispose();
    reader.dispose();
});

test("@core projects: two stores never miss a session added in a tight loop", () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-store-"));
    homes.push(dir);
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const writer = new ProjectStore(profile);
    const reader = new ProjectStore(profile);
    const projectId = writer.create({ title: "Crow project" }).id;
    expect(reader.forSession("absent").project).toBeNull();

    for (let index = 0; index < 40; index += 1) {
        const sessionId = `thread-${index}`;
        writer.addSession({ projectId, sessionId, role: "thread" });
        expect(reader.forSession(sessionId).project?.id).toBe(projectId);
    }
    writer.dispose();
    reader.dispose();
});

test("@core projects: unknown and malformed ids are refused before disk access", () => {
    const h = harness();
    expect(failure(() => request(h, "get", { id: "missing" })).status).toBe(400);
    expect(failure(() => request(h, "get", { id: "proj_00000000000000000000000000" })).status).toBe(404);
    expect(failure(() => request(h, "create", { title: "" })).status).toBe(400);
    expect(failure(() => request(h, "create", { title: "x".repeat(201) })).status).toBe(400);
    expect(failure(() => request(h, "create", { title: "ok", ask: "x".repeat(2_049) })).status).toBe(413);
});

test("@core projects: delete moves the project and returns every session id in record order", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");
    const description = request<ProjectDescription>(h, "get-description", { project_id: id });
    request(h, "set-description", { project_id: id, text: "Crow notes", base_version: description.version });

    expect(request<DeleteResult>(h, "delete", { id })).toEqual({ deleted: true, sessions: ["coordinator-1", "thread-1"] });
    expect(existsSync(join(h.root, id))).toBe(false);
    expect(existsSync(join(h.dir, "profile", ".trash", id, "project.json"))).toBe(true);
    expect(request<{ projects: ProjectSummary[] }>(h, "list", {}).projects.map((project) => project.id)).not.toContain(id);
    expect(failure(() => request(h, "get", { id })).status).toBe(404);
    expect(failure(() => request(h, "delete", { id })).status).toBe(404);
});

test("@core projects: a deleted project no longer owns its sessions", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "coordinator-1", "coordinator");
    addSession(h, id, "thread-1");
    expect(request<{ project: { id: string } | null }>(h, "for-session", { session_id: "thread-1" }).project?.id).toBe(id);

    request(h, "delete", { id });
    expect(request<SessionPlan>(h, "for-session", { session_id: "thread-1" })).toEqual({ project: null });
    expect(request(h, "owned-sessions", { session_ids: ["thread-1"] })).not.toEqual(expect.objectContaining({ projects: [expect.objectContaining({ id })] }));
});

test("@core projects: a fresh store does not list a deleted project", () => {
    const h = harness();
    const kept = create(h, "Kept project");
    const removed = create(h, "Removed project");
    request(h, "delete", { id: removed });

    const reopened = new ProjectStore(join(h.dir, "profile"), { now: () => h.clock.now });
    expect(reopened.list({}).projects.map((project) => project.id)).toEqual([kept]);
    expect(reopened.forSession("thread-missing").project).toBeNull();
    reopened.dispose();
});

test("@core projects: a store already holding the project sees it deleted by another store", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    const other = new ProjectStore(join(h.dir, "profile"), { now: () => h.clock.now });
    expect(other.forSession("thread-1").project?.id).toBe(id);
    expect(other.list({}).projects.map((project) => project.id)).toContain(id);

    request(h, "delete", { id });
    expect(other.forSession("thread-1").project).toBeNull();
    expect(other.list({}).projects.map((project) => project.id)).not.toContain(id);
    expect(failure(() => other.get(id)).status).toBe(404);
    other.dispose();
});

test("@core projects: delete lands at a suffixed trash name when the trash folder already holds the id", () => {
    const h = harness();
    const id = create(h, "Crow project");
    const collision = join(h.dir, "profile", ".trash", id);
    mkdirSync(collision, { recursive: true });
    writeFileSync(join(collision, "marker.txt"), "earlier delete");

    h.clock.now += 1_000;
    request(h, "delete", { id });
    expect(existsSync(join(collision, "marker.txt"))).toBe(true);
    expect(existsSync(join(h.dir, "profile", ".trash", `${id}-${h.clock.now}`, "project.json"))).toBe(true);
});

test("@core projects: delete of an unreadable record moves the folder and reports no sessions", () => {
    const h = harness();
    const id = create(h, "Crow project");
    addSession(h, id, "thread-1");
    writeFileSync(join(h.root, id, "project.json"), "{ not json");

    expect(request<DeleteResult>(h, "delete", { id })).toEqual({ deleted: true, sessions: [] });
    expect(existsSync(join(h.dir, "profile", ".trash", id, "project.json"))).toBe(true);
});

test("@core projects: delete refuses a malformed id and a project that never existed", () => {
    const h = harness();
    expect(failure(() => request(h, "delete", { id: "bad" })).status).toBe(400);
    expect(failure(() => request(h, "delete", { id: "proj_00000000000000000000000000" })).status).toBe(404);
});

test("projects: delete and list timing at the project cap", () => {
    const h = harness();
    const ids: string[] = [];
    for (let index = 0; index < MAX_PROJECTS; index += 1) {
        h.clock.now += 1;
        ids.push(create(h, `Project ${index}`));
    }
    expect(failure(() => create(h, "One past the cap")).status).toBe(409);

    const listStart = performance.now();
    request(h, "list", {});
    const listMs = performance.now() - listStart;

    const deleteStart = performance.now();
    request(h, "delete", { id: ids[MAX_PROJECTS / 2]! });
    const deleteMs = performance.now() - deleteStart;

    console.log(`projects at ${MAX_PROJECTS} (cap): delete ${deleteMs.toFixed(2)} ms, list ${listMs.toFixed(2)} ms`);
    expect(deleteMs).toBeLessThan(50);
    expect(listMs).toBeLessThan(50);
    expect(request<{ total: number }>(h, "list", {}).total).toBe(MAX_PROJECTS - 1);
});

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openProjects } from "../../extensions/projects/runtime.ts";
import { applyProjectDescriptionEffect } from "../../src/host/agent-registry/project-description.ts";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { ProjectDescriptionEffect, ToolOutput } from "../../src/tools/types.ts";

const roots: string[] = [];

afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const STALE = "The description changed since you read it. Call read_description and apply your change to the current text.";
const OVER_CAP = "The description is over 65536 bytes. Shorten it.";
const TOO_LARGE = "The description file is over 65536 bytes, so it was not read. Write a shorter replacement with base_version \"oversized\".";

function harness() {
    const root = mkdtempSync(join(tmpdir(), "vera-project-description-"));
    roots.push(root);
    const profile = join(root, "profile");
    mkdirSync(profile, { recursive: true });
    const projects = openProjects(profile);
    const registry = {
        options: {
            projectRequest: async (name: string, payload: unknown) =>
                projects.handle(name as never, payload as never),
        },
    } as unknown as AgentRegistry;
    const create = (title: string, coordinator: string) => {
        const id = (projects.handle("create", { title }) as { id: string }).id;
        projects.handle("add-session", {
            project_id: id,
            session_id: coordinator,
            role: "coordinator",
        });
        return id;
    };
    const a = create("Crow chart", "coordinator-a");
    const b = create("Heron chart", "coordinator-b");
    projects.handle("add-session", {
        project_id: a,
        session_id: "thread-a",
        role: "thread",
    });
    return {
        root,
        projects,
        registry,
        a,
        b,
        pathA: join(profile, "projects", a, "description.md"),
        pathB: join(profile, "projects", b, "description.md"),
    };
}

async function call(
    registry: AgentRegistry,
    caller: string,
    effect: ProjectDescriptionEffect,
): Promise<ToolOutput> {
    const result = await applyProjectDescriptionEffect(
        registry,
        caller,
        effect,
        new AbortController().signal,
    );
    return output(result);
}

function output(result: ToolOutput): ToolOutput {
    if (result.kind !== "output") throw new Error(`unexpected result ${result.kind}`);
    return result;
}

async function read(registry: AgentRegistry, caller: string) {
    const result = await call(registry, caller, { type: "read_description" });
    expect(result.isError).toBe(false);
    return JSON.parse(result.output) as { text: string; version: string };
}

async function write(
    registry: AgentRegistry,
    caller: string,
    text: string,
    baseVersion: string,
) {
    return await call(registry, caller, {
        type: "write_description",
        text,
        baseVersion,
    });
}

test("@core a coordinator reads, writes and rereads the project description", async () => {
    const h = harness();
    const initial = await read(h.registry, "coordinator-a");
    expect(initial.text).toBe("## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n");
    const written = await write(h.registry, "coordinator-a", "## Goals\n\nship it\n", initial.version);
    expect(written.isError).toBe(false);
    const version = (JSON.parse(written.output) as { version: string }).version;
    const again = await read(h.registry, "coordinator-a");
    expect(again).toEqual({ text: "## Goals\n\nship it\n", version });
    expect(readFileSync(h.pathA, "utf8")).toBe("## Goals\n\nship it\n");
});

test("@core a stale write keeps the text and uses the approved message", async () => {
    const h = harness();
    const first = await read(h.registry, "coordinator-a");
    await write(h.registry, "coordinator-a", "## Goals\n\nfirst\n", first.version);
    const stale = await write(h.registry, "coordinator-a", "## Goals\n\nsecond\n", first.version);
    expect(stale).toEqual({ kind: "output", output: STALE, isError: true });
    expect(readFileSync(h.pathA, "utf8")).toBe("## Goals\n\nfirst\n");
});

test("@core a hand edit between read and write is refused and left in place", async () => {
    const h = harness();
    const initial = await read(h.registry, "coordinator-a");
    writeFileSync(h.pathA, "## Goals\n\nhand edit\n");
    const stale = await write(h.registry, "coordinator-a", "## Goals\n\nmine\n", initial.version);
    expect(stale).toEqual({ kind: "output", output: STALE, isError: true });
    expect(readFileSync(h.pathA, "utf8")).toBe("## Goals\n\nhand edit\n");
});

test("@core an over-cap write uses the approved message", async () => {
    const h = harness();
    const initial = await read(h.registry, "coordinator-a");
    const text = "é".repeat(32_769);
    expect(Buffer.byteLength(text, "utf8")).toBe(65_538);
    const over = await write(h.registry, "coordinator-a", text, initial.version);
    expect(over).toEqual({ kind: "output", output: OVER_CAP, isError: true });
    expect(readFileSync(h.pathA, "utf8")).toBe(initial.text);
});

test("@core a hand-edited oversized description reads as too large and is replaceable", async () => {
    const h = harness();
    writeFileSync(h.pathA, "x".repeat(65_537));
    const tooLarge = await call(h.registry, "coordinator-a", { type: "read_description" });
    expect(tooLarge).toEqual({ kind: "output", output: TOO_LARGE, isError: true });
    const replaced = await write(h.registry, "coordinator-a", "## Goals\n\nshort\n", "oversized");
    expect(replaced.isError).toBe(false);
    const again = await read(h.registry, "coordinator-a");
    expect(again.text).toBe("## Goals\n\nshort\n");
});

test("@core description tools use the caller's project and ignore a supplied id", async () => {
    const h = harness();
    const aInitial = await read(h.registry, "coordinator-a");
    const bInitial = await read(h.registry, "coordinator-b");
    await write(h.registry, "coordinator-b", "## Goals\n\nB only\n", bInitial.version);

    const spoofed = {
        type: "write_description",
        text: "## Goals\n\nA only\n",
        baseVersion: aInitial.version,
        project_id: h.b,
        id: h.b,
    } as unknown as ProjectDescriptionEffect;
    const result = await call(h.registry, "coordinator-a", spoofed);
    expect(result.isError).toBe(false);
    expect(readFileSync(h.pathB, "utf8")).toBe("## Goals\n\nB only\n");
    expect((await read(h.registry, "coordinator-a")).text).toBe("## Goals\n\nA only\n");
    expect((await read(h.registry, "coordinator-b")).text).toBe("## Goals\n\nB only\n");

    const readSpoofed = {
        type: "read_description",
        project_id: h.b,
    } as unknown as ProjectDescriptionEffect;
    const fromA = await call(h.registry, "coordinator-a", readSpoofed);
    expect((JSON.parse(fromA.output) as { text: string }).text).toBe("## Goals\n\nA only\n");
});

test("@core description tools refuse a thread and a plain session", async () => {
    const h = harness();
    const thread = await call(h.registry, "thread-a", { type: "read_description" });
    expect(thread).toEqual({
        kind: "output",
        output: "This session is not a project coordinator.",
        isError: true,
    });
    const plain = await call(h.registry, "nobody", {
        type: "write_description",
        text: "## Goals\n\nno\n",
        baseVersion: "a".repeat(64),
    });
    expect(plain).toEqual({
        kind: "output",
        output: "This session is not a project coordinator.",
        isError: true,
    });
    expect(readFileSync(h.pathA, "utf8")).toBe("## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n");
});

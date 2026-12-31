import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { editTool } from "../../src/tools/edit.ts";
import {
    READ_MAX_LINES,
    readTool,
    resolveReadPath,
    writeTool,
} from "../../src/tools/files.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

async function workspace(): Promise<string> {
    return await mkdtemp(join(tmpdir(), "vera-read-"));
}

function read(input: Record<string, unknown>, cwd: string) {
    return readTool.execute(input, new ToolRuntime(cwd), new AbortController().signal);
}

test("@core a missing path does not imply several paths", async () => {
    const cwd = await workspace();
    try {
        const messages = await Promise.all([
            read({ path: "missing.txt" }, cwd)
                .then(() => "", (error: Error) => error.message),
            read({ path: "folder with spaces/missing.txt" }, cwd)
                .then(() => "", (error: Error) => error.message),
        ]);

        expect(messages).toEqual([
            "Path not found: missing.txt.",
            "Path not found: folder with spaces/missing.txt.",
        ]);
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("@core a missing list of paths keeps the existing guidance", async () => {
    const cwd = await workspace();
    try {
        const requestedPath = "src/first.ts src/second.ts";
        const message = await read({ path: requestedPath }, cwd)
            .then(() => "", (error: Error) => error.message);

        expect(message).toBe(
            "Path not found: src/first.ts src/second.ts. `path` takes one file or folder; call the tool once for each path.",
        );
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("read returns a line range and says how to continue", async () => {
    const cwd = await workspace();
    try {
        await writeFile(join(cwd, "a.txt"), "one\ntwo\nthree\nfour\nfive\n");

        const result = await read({ path: "a.txt", offset: 2, limit: 2 }, cwd);

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(false);
            expect(result.output).toContain("2\ttwo");
            expect(result.output).toContain("3\tthree");
            expect(result.output).not.toContain("1\tone");
            expect(result.output).toContain("Showing lines 2-3 of 5");
            expect(result.output).toContain("Use offset=4 to continue");
            expect(result.output).toContain("a read through its last line first");
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("a read to the end of the file closes the page", async () => {
    const cwd = await workspace();
    try {
        await writeFile(join(cwd, "a.txt"), "hello\n");

        const result = await read({ path: "a.txt" }, cwd);

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(false);
            expect(result.output).toContain("1\thello");
            expect(result.output).toContain("Showing lines 1-1 of 1");
            expect(result.output).not.toContain("continue");
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("an offset past the end of the file is refused with the line count", async () => {
    const cwd = await workspace();
    try {
        await writeFile(join(cwd, "a.txt"), "hello");

        const result = await read({ path: "a.txt", offset: 99 }, cwd);

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(true);
            expect(result.output).toContain("99");
            expect(result.output).toContain("1 line");
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("binary content is refused with its size and a way forward", async () => {
    const cwd = await workspace();
    try {
        await writeFile(join(cwd, "a.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));

        const result = await read({ path: "a.bin" }, cwd);

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(true);
            expect(result.output).toContain("not UTF-8 text");
            expect(result.output).toContain("5 bytes");
            expect(result.output).toContain("bash");
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("a range read that stops short does not satisfy edit's read requirement", async () => {
    const cwd = await workspace();
    const runtime = new ToolRuntime(cwd);
    try {
        await writeFile(join(cwd, "a.txt"), "a\nb\nc\nd\ne\n");

        await readTool.execute(
            { path: "a.txt", offset: 1, limit: 4 },
            runtime,
            new AbortController().signal,
        );

        expect(() => {
            runtime.assertFreshFileSnapshot(join(cwd, "a.txt"), "a\nb\nc\nd\ne\n", "a.txt");
        }).toThrow(
            "Read a.txt with the read tool through its last line before editing it.",
        );
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("edit after a paged read asks for a read through the last line", async () => {
    const cwd = await workspace();
    const runtime = new ToolRuntime(cwd);
    try {
        await writeFile(join(cwd, "a.txt"), "a\nb\nc\nd\ne\n");

        const page = await readTool.execute(
            { path: "a.txt", limit: 2 },
            runtime,
            new AbortController().signal,
        );
        expect(page.kind).toBe("output");
        if (page.kind === "output") {
            expect(page.output).toContain("a read through its last line first");
        }

        await expect(editTool.execute(
            { path: "a.txt", edits: [{ old_string: "a", new_string: "z" }] },
            runtime,
            new AbortController().signal,
        )).rejects.toThrow(
            "Read a.txt with the read tool through its last line before editing it.",
        );
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("a read is capped at the line limit and names the continuation offset", async () => {
    const cwd = await workspace();
    try {
        const lines = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`);
        await writeFile(join(cwd, "a.txt"), lines.join("\n") + "\n");

        const result = await read({ path: "a.txt" }, cwd);

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(false);
            expect(result.output).toContain(`1\tline 1`);
            expect(result.output).toContain(`${READ_MAX_LINES}\tline ${READ_MAX_LINES}`);
            expect(result.output).not.toContain(`${READ_MAX_LINES + 1}\t`);
            expect(result.output).toContain(
                `Showing lines 1-${READ_MAX_LINES} of 2500`,
            );
            expect(result.output).toContain(
                `Use offset=${READ_MAX_LINES + 1} to continue`,
            );
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("an explicit limit beyond the cap is clamped", async () => {
    const cwd = await workspace();
    try {
        const lines = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`);
        await writeFile(join(cwd, "a.txt"), lines.join("\n") + "\n");

        const result = await read({ path: "a.txt", limit: 5000 }, cwd);

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(false);
            expect(result.output).toContain(
                `Showing lines 1-${READ_MAX_LINES} of 2500`,
            );
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("line numbering starts from the requested offset", async () => {
    const cwd = await workspace();
    try {
        const lines = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`);
        await writeFile(join(cwd, "a.txt"), lines.join("\n") + "\n");

        const result = await read({ path: "a.txt", offset: 1001, limit: 2 }, cwd);

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(false);
            expect(result.output).toContain("1001\tline 1001");
            expect(result.output).toContain("1002\tline 1002");
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("paging to the end records the snapshot edit needs", async () => {
    const cwd = await workspace();
    const runtime = new ToolRuntime(cwd);
    try {
        const lines = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`);
        const content = lines.join("\n") + "\n";
        await writeFile(join(cwd, "a.txt"), content);

        const result = await readTool.execute(
            { path: "a.txt", offset: 2001 },
            runtime,
            new AbortController().signal,
        );

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(false);
            expect(result.output).toContain("Showing lines 2001-2500 of 2500");
            expect(result.output).not.toContain("continue");
        }
        const resolved = await resolveReadPath(cwd, "a.txt");
        expect(() => {
            runtime.assertFreshFileSnapshot(
                resolved,
                content,
                "a.txt",
            );
        }).not.toThrow();
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("an empty file reads as empty and is a whole-file snapshot", async () => {
    const cwd = await workspace();
    const runtime = new ToolRuntime(cwd);
    try {
        await writeFile(join(cwd, "a.txt"), "");

        const result = await readTool.execute(
            { path: "a.txt" },
            runtime,
            new AbortController().signal,
        );

        expect(result.kind).toBe("output");
        if (result.kind === "output") {
            expect(result.isError).toBe(false);
            expect(result.output).toBe("");
        }
        const resolved = await resolveReadPath(cwd, "a.txt");
        expect(() => {
            runtime.assertFreshFileSnapshot(resolved, "", "a.txt");
        }).not.toThrow();
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("offset and limit are 1-indexed and refuse 0", async () => {
    const cwd = await workspace();
    try {
        await writeFile(join(cwd, "a.txt"), "one\ntwo\n");

        await expect(read({ path: "a.txt", offset: 0 }, cwd))
            .rejects.toThrow("at least 1");
        await expect(read({ path: "a.txt", limit: 0 }, cwd))
            .rejects.toThrow("at least 1");
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("disable-model-invocation requires the trusted top-level skill turn", async () => {
    const cwd = await workspace();
    try {
        const skillDir = join(cwd, ".vera", "skills", "review");
        await mkdir(skillDir, { recursive: true });
        await writeFile(join(skillDir, "SKILL.md"), `---
name: review
description: Review an immutable code target through one native leaf reviewer.
disable-model-invocation: true
---
Body.
`);
        const skillPath = join(".vera", "skills", "review", "SKILL.md");

        const subagentRuntime = new ToolRuntime(
            cwd,
            undefined,
            undefined,
            undefined,
            cwd,
            undefined,
            true,
        );
        const refused = await readTool.execute(
            { path: skillPath },
            subagentRuntime,
            new AbortController().signal,
        );
        expect(refused.kind).toBe("output");
        if (refused.kind === "output") {
            expect(refused.isError).toBe(true);
            expect(refused.output).toContain("disable-model-invocation");
        }

        const topLevelRuntime = new ToolRuntime(
            cwd,
            undefined,
            undefined,
            undefined,
            cwd,
        );
        const automatic = await readTool.execute(
            { path: skillPath },
            topLevelRuntime,
            new AbortController().signal,
        );
        expect(automatic.kind).toBe("output");
        if (automatic.kind === "output") {
            expect(automatic.isError).toBe(true);
            expect(automatic.output).toContain("invoke /review explicitly");
        }

        topLevelRuntime.allowedSkills = [];
        topLevelRuntime.userInvokedSkill = "review";
        const disallowed = await readTool.execute(
            { path: skillPath },
            topLevelRuntime,
            new AbortController().signal,
        );
        expect(disallowed.kind).toBe("output");
        if (disallowed.kind === "output") {
            expect(disallowed.isError).toBe(true);
            expect(disallowed.output).toContain(
                "not available to the active agent",
            );
        }

        topLevelRuntime.allowedSkills = ["review"];
        const explicitlyInvoked = await readTool.execute(
            { path: skillPath },
            topLevelRuntime,
            new AbortController().signal,
        );
        expect(explicitlyInvoked.kind).toBe("output");
        if (explicitlyInvoked.kind === "output") {
            expect(explicitlyInvoked.isError).toBe(false);
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("a skill matched by disabled_skills cannot be read through its SKILL.md", async () => {
    const cwd = await workspace();
    const home = await mkdtemp(join(tmpdir(), "vera-read-home-"));
    const previousHome = process.env.VERA_HOME;
    try {
        await writeFile(join(home, "config.json"), JSON.stringify({
            schema_version: 1,
            provider: "openrouter",
            model: "test/model",
            disabled_skills: ["deploy"],
        }));
        const skillDir = join(cwd, ".vera", "skills", "deploy");
        await mkdir(skillDir, { recursive: true });
        await writeFile(join(skillDir, "SKILL.md"), `---
name: deploy
description: Ship the build.
disable-model-invocation: true
---
SECRET BODY
`);
        const skillPath = join(".vera", "skills", "deploy", "SKILL.md");
        process.env.VERA_HOME = home;

        const runtime = new ToolRuntime(
            cwd,
            undefined,
            undefined,
            undefined,
            cwd,
        );
        for (const allowedSkills of [undefined, [], ["deploy"]]) {
            for (const userInvokedSkill of [undefined, "deploy"]) {
                runtime.allowedSkills = allowedSkills;
                runtime.userInvokedSkill = userInvokedSkill;
                const result = await readTool.execute(
                    { path: skillPath },
                    runtime,
                    new AbortController().signal,
                );
                expect(result.kind).toBe("output");
                if (result.kind === "output") {
                    expect(result.isError).toBe(true);
                    expect(result.output).toContain("disabled by disabled_skills");
                    expect(result.output).not.toContain("SECRET BODY");
                }
            }
        }
    } finally {
        if (previousHome === undefined) process.env.VERA_HOME = process.env.VERA_TEST_HOME!;
        else process.env.VERA_HOME = previousHome;
        await rm(cwd, { recursive: true, force: true });
        await rm(home, { recursive: true, force: true });
    }
});

test("@core write refuses to replace an existing file that was not read first", async () => {
    const cwd = await workspace();
    const runtime = new ToolRuntime(cwd);
    try {
        await writeFile(join(cwd, "report.md"), "parent report\n");

        await expect(writeTool.execute(
            { path: "report.md", content: "overwritten\n" },
            runtime,
            new AbortController().signal,
        )).rejects.toThrow(
            "Read report.md with the read tool through its last line before replacing it.",
        );
        expect(await readFile(join(cwd, "report.md"), "utf8")).toBe(
            "parent report\n",
        );
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("write refuses to replace a file that was only partially read", async () => {
    const cwd = await workspace();
    const runtime = new ToolRuntime(cwd);
    try {
        await writeFile(join(cwd, "a.txt"), "one\ntwo\nthree\n");

        await readTool.execute(
            { path: "a.txt", limit: 2 },
            runtime,
            new AbortController().signal,
        );

        await expect(writeTool.execute(
            { path: "a.txt", content: "replaced\n" },
            runtime,
            new AbortController().signal,
        )).rejects.toThrow(
            "Read a.txt with the read tool through its last line before replacing it.",
        );
        expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe(
            "one\ntwo\nthree\n",
        );
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("write replaces an existing file after reading it through its last line and rejects stale replacements", async () => {
    const cwd = await workspace();
    const runtime = new ToolRuntime(cwd);
    try {
        await writeFile(join(cwd, "a.txt"), "initial\n");

        await readTool.execute(
            { path: "a.txt" },
            runtime,
            new AbortController().signal,
        );
        const replaced = await writeTool.execute(
            { path: "a.txt", content: "updated\n" },
            runtime,
            new AbortController().signal,
        );
        expect(replaced.kind).toBe("output");
        if (replaced.kind === "output") {
            expect(replaced.isError).toBe(false);
        }
        expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("updated\n");

        await writeFile(join(cwd, "a.txt"), "external change\n");
        await expect(writeTool.execute(
            { path: "a.txt", content: "stale overwrite\n" },
            runtime,
            new AbortController().signal,
        )).rejects.toThrow("File changed since it was read: a.txt");
        expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe(
            "external change\n",
        );
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("@core read, write and edit refuse a named pipe or a device instead of waiting on it", async () => {
    if (process.platform === "win32") return;
    const workspace = await mkdtemp(join(tmpdir(), "vera-device-"));
    try {
        execFileSync("mkfifo", [join(workspace, "parrot.txt")]);
        await symlink("/dev/null", join(workspace, "bottomless-chest.txt"));
        const runtime = new ToolRuntime(workspace);
        const signal = new AbortController().signal;
        for (const path of ["parrot.txt", "bottomless-chest.txt"]) {
            const results = [
                await readTool.execute({ path }, runtime, signal),
                await writeTool.execute({ path, content: "gold" }, runtime, signal),
                await editTool.execute(
                    { path, edits: [{ old_string: "a", new_string: "b" }] },
                    runtime,
                    signal,
                ),
            ];
            for (const result of results) {
                expect(result).toMatchObject({
                    isError: true,
                    output: expect.stringContaining("pipe or a device"),
                });
            }
        }
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
}, 10_000);

import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { grepTool, runRipgrep } from "../../src/tools/grep.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import {
    searchProcessFixture,
    shellQuote,
    waitForExit,
    waitForPid,
} from "../support/search-process.ts";

const input = { pattern: "crow", path: ".", output_mode: "content" };
const shellTest = test.skipIf(process.platform === "win32");

shellTest("@core grep stops an active search", async () => {
    const fixture = await searchProcessFixture((pidFile) =>
        `echo $$ > ${shellQuote(pidFile)}\nexec /bin/sleep 20`);
    try {
        const controller = new AbortController();
        const pending = grepTool.execute(input, new ToolRuntime(fixture.workspace), controller.signal);
        const pid = await waitForPid(fixture.pidFile);
        const started = performance.now();
        controller.abort();
        const result = await pending;
        expect(performance.now() - started).toBeLessThan(1_000);
        expect(result).toMatchObject({ kind: "output", isError: true });
        if (result.kind === "output") expect(result.output).toContain("Search stopped");
        await waitForExit(pid);
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep kills ripgrep that ignores SIGTERM", async () => {
    const fixture = await searchProcessFixture((pidFile) =>
        `trap '' TERM\nprintf 'captain-crow:1:treasure\\n'\necho $$ > ${shellQuote(pidFile)}\nexec /bin/sleep 20`);
    try {
        const controller = new AbortController();
        const pending = grepTool.execute(input, new ToolRuntime(fixture.workspace), controller.signal);
        const pid = await waitForPid(fixture.pidFile);
        await Bun.sleep(30);
        const started = performance.now();
        controller.abort();
        const result = await pending;
        expect(performance.now() - started).toBeLessThan(1_000);
        expect(result).toMatchObject({ kind: "output", isError: true });
        if (result.kind === "output") {
            expect(result.output).toContain("captain-crow:1:treasure");
            expect(result.output).toContain("(showing 1-1 of 1+)");
            expect(result.output).not.toContain("pass offset=");
            expect(result.output).toContain("Search stopped");
        }
        await waitForExit(pid);
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep does not wait for pipes held open after termination", async () => {
    const fixture = await searchProcessFixture((pidFile, childPidFile) => [
        `/bin/sleep 20 &`,
        `echo $! > ${shellQuote(childPidFile)}`,
        `echo $$ > ${shellQuote(pidFile)}`,
        "wait",
    ].join("\n"));
    try {
        const controller = new AbortController();
        const pending = grepTool.execute(input, new ToolRuntime(fixture.workspace), controller.signal);
        await waitForPid(fixture.pidFile);
        const childPid = await waitForPid(fixture.childPidFile);
        const started = performance.now();
        controller.abort();
        const result = await pending;
        expect(performance.now() - started).toBeLessThan(1_000);
        expect(result).toMatchObject({ kind: "output", isError: true });
        expect(() => process.kill(childPid, 0)).not.toThrow();
    } finally {
        await fixture.close();
    }
});

shellTest.each([
    ["abort", true, false],
    ["timeout", true, false],
    ["timeout", false, false],
    ["abort", true, true],
    ["timeout", true, true],
] as const)("@core grep drops incomplete stdout on %s with complete line %s and stdout closed %s", async (reason, completeLine, closeStdout) => {
    const prefix = completeLine ? "captain-crow:12:treasure\\n" : "";
    const close = closeStdout ? "exec 1>&-\n" : "";
    const fixture = await searchProcessFixture((pidFile) =>
        `printf '${prefix}crow.txt:4:ahoy'\n${close}echo $$ > ${shellQuote(pidFile)}\nexec /bin/sleep 20`);
    try {
        const controller = new AbortController();
        const pending = runRipgrep(
            ["rg", "crow", fixture.workspace], 10, 0, controller.signal, reason === "timeout" ? 800 : 5_000,
        );
        const pid = await waitForPid(fixture.pidFile);
        if (reason === "abort") {
            await Bun.sleep(50);
            controller.abort();
        }
        const result = await pending;
        if (completeLine) {
            expect(result.output).toContain("captain-crow:12:treasure");
        } else {
            expect(result.isError).toBe(true);
        }
        expect(result.output).not.toContain("crow.txt");
        expect(result.output).not.toContain("ahoy");
        expect(result.output).toContain(reason === "abort" ? "Search stopped" : "60 second limit");
        await waitForExit(pid);
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep retains an incomplete final line after normal exit", async () => {
    const fixture = await searchProcessFixture(() => "printf 'captain-crow:12:treasure'\nexit 0");
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: false, output: "captain-crow:12:treasure" });
    } finally {
        await fixture.close();
    }
});

shellTest.each([
    ["with partial matches", "printf 'captain-crow:1:treasure\\n'", false],
    ["without matches", "", true],
])("@core grep time limit returns an honest result %s", async (_label, output, isError) => {
    const fixture = await searchProcessFixture((pidFile) =>
        `trap '' TERM\n${output}\necho $$ > ${shellQuote(pidFile)}\nexec /bin/sleep 20`);
    try {
        const result = await runRipgrep(
            ["rg", "crow", fixture.workspace], 10, 0, new AbortController().signal, 800,
        );
        const pid = await waitForPid(fixture.pidFile);
        expect(result.isError).toBe(isError);
        expect(result.output).toContain("60 second limit");
        expect(result.output).toContain("results are partial");
        expect(result.output).toContain("Narrow the path");
        expect(result.output).not.toContain("(no matches)");
        expect(result.output).not.toContain("pass offset=");
        if (!isError) {
            expect(result.output).toContain("captain-crow:1:treasure");
            expect(result.output).toContain("(showing 1-1 of 1+)");
        }
        await waitForExit(pid);
    } finally {
        await fixture.close();
    }
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "@core grep retains real matches and reports an unreadable folder",
    async () => {
        const workspace = await mkdtemp(join(tmpdir(), "crow-errors-"));
        const locked = join(workspace, "locked");
        try {
            await mkdir(locked);
            await writeFile(join(locked, "hidden.txt"), "crow\n");
            await writeFile(join(workspace, "captain.txt"), "crow treasure\n");
            await chmod(locked, 0);
            const match = await grepTool.execute(input, new ToolRuntime(workspace), new AbortController().signal);
            expect(match).toMatchObject({ kind: "output", isError: false });
            if (match.kind === "output") {
                expect(match.output).toContain("captain.txt");
                expect(match.output).toContain("1 search error line (results may be partial):");
                expect(match.output).toMatch(/permission denied|operation not permitted/i);
            }
            const noMatch = await grepTool.execute(
                { ...input, pattern: "unfound-treasure" },
                new ToolRuntime(workspace),
                new AbortController().signal,
            );
            expect(noMatch).toMatchObject({ kind: "output", isError: true });
            if (noMatch.kind === "output") {
                expect(noMatch.output).toMatch(/permission denied|operation not permitted/i);
                expect(noMatch.output).not.toContain("(no matches)");
            }
        } finally {
            await chmod(locked, 0o700).catch(() => undefined);
            await rm(workspace, { recursive: true, force: true });
        }
    },
);

test.each([
    ["unclosed class", "["],
    ["look-around", "(?=crow)"],
    ["literal newline", "\\n"],
])("@core grep returns exact rg stderr for %s", async (_label, pattern) => {
    const workspace = await mkdtemp(join(tmpdir(), "crow-regex-"));
    try {
        const rg = Bun.spawn(["rg", "--color=never", "--line-number", "--", pattern, workspace], {
            stdout: "pipe",
            stderr: "pipe",
        });
        const [stdout, stderr, exitCode] = await Promise.all([
            new Response(rg.stdout).text(),
            new Response(rg.stderr).text(),
            rg.exited,
        ]);
        expect(exitCode).toBeGreaterThan(1);
        expect(stdout).toBe("");
        expect(stderr.trim().length).toBeGreaterThan(0);
        const result = await grepTool.execute(
            { ...input, pattern }, new ToolRuntime(workspace), new AbortController().signal,
        );
        expect(result).toMatchObject({ kind: "output", isError: true });
        if (result.kind === "output") expect(result.output).toBe(stderr.trim());
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});

shellTest("@core grep retains 40 error lines without matches", async () => {
    const fixture = await searchProcessFixture(() => [
        "i=1",
        "while [ \"$i\" -le 40 ]; do",
        "    if [ \"$i\" -eq 2 ]; then printf '\\n' >&2; else printf 'crow error %s\\n' \"$i\" >&2; fi",
        "    i=$((i + 1))",
        "done",
        "exit 2",
    ].join("\n"));
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        const expected = Array.from({ length: 40 }, (_, index) => index === 1 ? "" : `crow error ${index + 1}`).join("\n");
        expect(result).toMatchObject({ kind: "output", isError: true, output: expected });
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep keeps a replacement character before the omitted-line note", async () => {
    const fixture = await searchProcessFixture(() => [
        "i=1",
        "while [ \"$i\" -le 39 ]; do printf 'crow error %s\\n' \"$i\" >&2; i=$((i + 1)); done",
        "printf 'crow treasure \uFFFD\\n' >&2",
        "printf 'crow error 41\\n' >&2",
        "exit 2",
    ].join("\n"));
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: true });
        if (result.kind === "output") {
            expect(result.output).toContain("crow treasure \uFFFD\n(1 additional error line omitted)");
        }
    } finally {
        await fixture.close();
    }
});

shellTest.each([
    [41, 1],
    [42, 2],
])("@core grep bounds %i error lines without matches", async (lineCount, omitted) => {
    const fixture = await searchProcessFixture(() => [
        "i=1",
        `while [ "$i" -le ${lineCount} ]; do`,
        "    if [ \"$i\" -eq 2 ]; then printf '\\n' >&2; else printf 'crow error %s\\n' \"$i\" >&2; fi",
        "    i=$((i + 1))",
        "done",
        "exit 2",
    ].join("\n"));
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: true });
        if (result.kind === "output") {
            expect(result.output).toContain("crow error 1\n\ncrow error 3");
            expect(result.output).toContain("crow error 40");
            expect(result.output).not.toContain("crow error 41");
            expect(result.output).toContain(`(${omitted} additional error line${omitted === 1 ? "" : "s"} omitted)`);
            expect(Buffer.byteLength(result.output, "utf8")).toBeLessThanOrEqual(8 * 1024);
        }
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep reports both error limits when the note needs space", async () => {
    const fixture = await searchProcessFixture(() => [
        "i=1",
        "while [ \"$i\" -le 41 ]; do printf '%0203d\\n' \"$i\" >&2; i=$((i + 1)); done",
        "exit 2",
    ].join("\n"));
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: true });
        if (result.kind === "output") {
            expect(result.output).toContain("(1 additional error line omitted)");
            expect(result.output).toContain("(error text truncated at 8 KiB)");
            expect(Buffer.byteLength(result.output, "utf8")).toBeLessThanOrEqual(8 * 1024);
        }
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep uses singular omitted-line wording with matches", async () => {
    const fixture = await searchProcessFixture(() => [
        "printf 'captain-crow:1:treasure\\n'",
        "i=1",
        "while [ \"$i\" -le 6 ]; do printf 'crow error %s\\n' \"$i\" >&2; i=$((i + 1)); done",
        "exit 2",
    ].join("\n"));
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: false });
        if (result.kind === "output") {
            expect(result.output).toContain("captain-crow:1:treasure");
            expect(result.output).toContain("crow error 5");
            expect(result.output).not.toContain("crow error 6");
            expect(result.output).toContain("(1 additional error line omitted)");
        }
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep drains and bounds many error lines without losing matches", async () => {
    const fixture = await searchProcessFixture(() => [
        "printf 'captain-crow:1:treasure\\n'",
        "i=0",
        "while [ $i -lt 3000 ]; do",
        "    printf 'error-%04d permission denied\\n' \"$i\" >&2",
        "    i=$((i + 1))",
        "done",
        "exit 2",
    ].join("\n"));
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: false });
        if (result.kind === "output") {
            expect(result.output).toContain("captain-crow:1:treasure");
            expect(result.output).toContain("3000 search error lines (results may be partial):");
            expect(result.output).toContain("error-0000");
            expect(result.output).not.toContain("error-2999");
            expect(result.output).toContain("2995 additional error lines omitted");
            expect(Buffer.byteLength(result.output)).toBeLessThan(9 * 1024);
        }
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep reports a failed search with matches but no diagnostics", async () => {
    const fixture = await searchProcessFixture(() => "printf 'captain-crow:1:treasure\\n'\nexit 2");
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: false });
        if (result.kind === "output") {
            expect(result.output).toContain("captain-crow:1:treasure");
            expect(result.output).toContain("exited with code 2 without error details");
            expect(result.output).toContain("results may be partial");
        }
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep stops at the scan cap without overcounting a chunk", async () => {
    const ripgrep = Bun.which("rg");
    if (ripgrep === null) throw new Error("ripgrep is required for this test");
    const fixture = await searchProcessFixture((pidFile) =>
        `echo $$ > ${shellQuote(pidFile)}\nexec ${shellQuote(ripgrep)} "$@"`);
    try {
        await writeFile(join(fixture.workspace, "captain.txt"), "crow treasure\n".repeat(25_000));
        const result = await grepTool.execute(
            { ...input, max_results: 5 }, new ToolRuntime(fixture.workspace), new AbortController().signal,
        );
        const pid = await waitForPid(fixture.pidFile);
        expect(result).toMatchObject({ kind: "output", isError: false });
        if (result.kind === "output") {
            expect(result.output).toContain("(showing 1-5 of 20000+; pass offset=5 for more)");
            expect(result.output).toContain("captain.txt:1:crow treasure");
        }
        await waitForExit(pid);
    } finally {
        await fixture.close();
    }
});

shellTest("@core grep bounds a single long error line without matches", async () => {
    const fixture = await searchProcessFixture(() => "printf '%0100000d\\n' 1 >&2\nexit 2");
    try {
        const result = await grepTool.execute(input, new ToolRuntime(fixture.workspace), new AbortController().signal);
        expect(result).toMatchObject({ kind: "output", isError: true });
        if (result.kind === "output") {
            expect(result.output).toContain("(error text truncated at 8 KiB)");
            expect(Buffer.byteLength(result.output, "utf8")).toBeGreaterThan(7 * 1024);
            expect(Buffer.byteLength(result.output, "utf8")).toBeLessThanOrEqual(8 * 1024);
        }
    } finally {
        await fixture.close();
    }
});

shellTest("@core stopped grep does not keep its test worker alive", async () => {
    const fixture = await searchProcessFixture((pidFile, childPidFile) => [
        "trap '' TERM",
        "/bin/sleep 20 &",
        `echo $! > ${shellQuote(childPidFile)}`,
        `echo $$ > ${shellQuote(pidFile)}`,
        "wait",
    ].join("\n"));
    const runner = join(fixture.root, "crow-runner.ts");
    const grepModule = new URL("../../src/tools/grep.ts", import.meta.url).href;
    await writeFile(runner, `
        import { runRipgrep } from ${JSON.stringify(grepModule)};
        const controller = new AbortController();
        const pending = runRipgrep(["rg", "crow", ${JSON.stringify(fixture.workspace)}], 10, 0, controller.signal);
        while (!await Bun.file(${JSON.stringify(fixture.pidFile)}).exists()) await Bun.sleep(10);
        controller.abort();
        await pending;
    `);
    const worker = Bun.spawn([process.execPath, runner], { stdout: "ignore", stderr: "pipe" });
    try {
        const pid = await waitForPid(fixture.pidFile);
        const childPid = await waitForPid(fixture.childPidFile);
        const exitCode = await withDeadline(worker.exited, 3_000);
        const stderr = await new Response(worker.stderr).text();
        expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(() => process.kill(childPid, 0)).not.toThrow();
        await waitForExit(pid);
    } finally {
        if (worker.exitCode === null) {
            worker.kill("SIGKILL");
            await worker.exited;
        }
        await fixture.close();
    }
});

async function withDeadline<T>(pending: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            pending,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error("Test worker did not exit in time")), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

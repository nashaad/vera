import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDesktopBootSource, needsLoginShellPath } from "../../src/host/desktop-boot-environment.ts";
import { defaultHostLogPath } from "../../src/host/host-log.ts";
import { loginShellEnvironment } from "../../src/host/login-shell-path.ts";

test("@core login shell lookup is limited to a desktop first boot with a bare path", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-desktop-path-"));
    try {
        const bare = { PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" };
        expect(needsLoginShellPath(home, "desktop", bare, "darwin")).toBe(true);
        expect(needsLoginShellPath(home, "desktop", {}, "linux")).toBe(true);
        expect(needsLoginShellPath(home, "desktop", { PATH: "" }, "linux")).toBe(true);
        expect(needsLoginShellPath(home, "cli", bare, "darwin")).toBe(false);
        expect(needsLoginShellPath(home, "desktop", bare, "win32")).toBe(false);
        expect(needsLoginShellPath(home, "desktop", { PATH: "/opt/crow/bin:/usr/bin" }, "darwin")).toBe(false);
        expect(needsLoginShellPath(home, "desktop", { PATH: ":/usr/bin" }, "darwin")).toBe(false);
        mkdirSync(join(home, "machine"));
        writeFileSync(join(home, "machine", "env"), "unread contents");
        expect(needsLoginShellPath(home, "desktop", bare, "darwin")).toBe(false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core retries use the same login shell result", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-desktop-path-"));
    try {
        let calls = 0;
        const probe: typeof loginShellEnvironment = async (source) => {
            calls += 1;
            return { ...source, PATH: "/opt/crow/bin:/usr/bin" };
        };
        const prepare = createDesktopBootSource(probe, "darwin");
        expect(await prepare(home, "cli", { PATH: "/usr/bin" })).toBeUndefined();
        expect(calls).toBe(0);
        const first = await prepare(home, "desktop", { PATH: "/usr/bin" });
        const second = await prepare(home, "desktop", { PATH: "/bin" });
        expect(calls).toBe(1);
        expect(second).toEqual(first);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("desktop probe uses the selected home's configuration names", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-desktop-path-"));
    try {
        writeFileSync(join(home, "config.json"), '{"token":"{env:CROW_TOKEN}"}');
        let calls = 0;
        const prepare = createDesktopBootSource((source, options) => loginShellEnvironment(source, {
            ...options,
            shell: "/fake/sh",
            runShell: async ({ command }) => {
                calls += 1;
                const markers = [...command.matchAll(/'(__vera_[^']+)'/g)].map((match) => match[1]);
                return `${markers[0]}/opt/crow/bin${markers[1]}CROW_TOKEN\0crow-value\0${markers[2]}`;
            },
        }), "darwin");
        const result = await prepare(home, "desktop", { PATH: "/usr/bin" });
        expect(result?.CROW_TOKEN).toBe("crow-value");
        expect(calls).toBe(1);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core shell failure falls back and writes one value-free boot log line", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-desktop-path-"));
    try {
        const source = { PATH: "/usr/bin", PRIVATE_VALUE: "private-value" };
        const prepare = createDesktopBootSource((environment, options) => loginShellEnvironment(environment, {
            ...options,
            runShell: async () => { throw new Error("private shell failure"); },
        }), "darwin");
        const result = await prepare(home, "desktop", source);
        let starts = 0;
        const start = async (environment: NodeJS.ProcessEnv | undefined) => { starts += 1; return environment; };
        expect(await start(result)).toEqual(source);
        expect(starts).toBe(1);
        const log = readFileSync(defaultHostLogPath(home), "utf8").trim().split("\n");
        expect(log).toHaveLength(1);
        expect(JSON.parse(log[0]!).type).toBe("login_shell_environment_fallback");
        expect(log[0]).not.toContain("private");
        expect(log[0]).not.toContain("/usr/bin");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core closed stdin does not stop a boot waiting for the shell", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-desktop-path-"));
    try {
        const environmentModule = new URL("../../src/host/desktop-boot-environment.ts", import.meta.url).href;
        const bootModule = new URL("../../src/host/boot.ts", import.meta.url).href;
        const script = `
            import { createDesktopBootSource } from ${JSON.stringify(environmentModule)};
            import { bootResidentHost } from ${JSON.stringify(bootModule)};
            let releaseProbe;
            let markStarted;
            const started = new Promise((resolve) => { markStarted = resolve; });
            const ended = new Promise((resolve) => process.stdin.once("end", resolve));
            process.stdin.resume();
            const prepare = createDesktopBootSource(async (source) => {
                markStarted();
                await new Promise((resolve) => { releaseProbe = resolve; });
                return source;
            }, "darwin");
            const boot = bootResidentHost({
                hostAnswer: async () => undefined,
                inspect: async () => ({ home: ${JSON.stringify(home)}, hostAnswers: false, lock: "absent", orphans: 0, unproven: 0, bootLoop: false }),
                recover: async () => ({ ok: true, lines: [] }),
                start: async () => {
                    await prepare(${JSON.stringify(home)}, "desktop", { PATH: "/usr/bin" });
                    return { pid: 123 };
                },
                rollback: async () => undefined,
                clearBootFailures: () => {},
                confirm: async () => false,
                render: () => {},
            });
            await started;
            await ended;
            releaseProbe();
            console.log((await boot).pid);
        `;
        const child = Bun.spawn([process.execPath, "-e", script], {
            stdin: "ignore", stdout: "pipe", stderr: "pipe",
            env: { ...process.env, HOME: home, VERA_HOME: home },
        });
        const [output, errors, exitCode] = await Promise.all([
            new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ]);
        expect({ exitCode, output: output.trim(), errors }).toEqual({ exitCode: 0, output: "123", errors: "" });
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

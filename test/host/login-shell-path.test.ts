import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostEnvironmentPath, seedHostEnvironmentFile, seededHostEnvironmentNames } from "../../src/host/host-environment.ts";
import { LOGIN_SHELL_OUTPUT_LIMIT, loginShellEnvironment, parseLoginShellOutput, type ShellRunner } from "../../src/host/login-shell-path.ts";

const markers = { start: "<start>", separator: "<separator>", end: "<end>" };
const output = (path: string, lang = "") => `noise${markers.start}${path}${markers.separator}${lang ? `LANG\0${lang}\0` : ""}${markers.end}noise`;
const fake = (path: string, lang = ""): ShellRunner => async ({ command }) => {
    const tokens = [...command.matchAll(/'(__vera_[^']+)'/g)].map((match) => match[1]);
    return `startup noise${tokens[0]}${path}${tokens[1]}${lang ? `LANG\0${lang}\0` : ""}${tokens[2]}trailing noise`;
};

describe("login shell environment", () => {
    test("seeds selected shell values without exposing a fixture secret", async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-shell-seed-"));
        const secret = "fixture-crow-secret-8472";
        const messages: string[] = [];
        let command = "";
        try {
            writeFileSync(join(home, "config.json"), '{"token":"{env:CROW_TOKEN}"}');
            const result = await loginShellEnvironment({ PATH: "/usr/bin", CROW_TOKEN: "inherited" }, {
                shell: "/bin/sh", home, log: (message) => messages.push(message),
                runShell: async (options) => {
                    command = options.command;
                    const tokens = [...command.matchAll(/'(__vera_[^']+)'/g)].map((match) => match[1]);
                    return `${tokens[0]}/opt/crow/bin${tokens[1]}CROW_API_KEY\0${secret}\0CROW_TOKEN\0shell\0${tokens[2]}`;
                },
            });
            expect(result.CROW_API_KEY === secret).toBe(true);
            expect(result.CROW_TOKEN).toBe("inherited");
            expect(command.includes(secret)).toBe(false);
            expect(messages.join().includes(secret)).toBe(false);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("filters exported shell data before the pipe and seeds once", async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-shell-filter-"));
        const secret = "fixture-crow-secret-3291";
        const excluded = "fixture-excluded-4852";
        const messages: string[] = [];
        let command = "";
        let wire = "";
        try {
            writeFileSync(join(home, "config.json"), '{"token":"{env:CROW_TOKEN}","invalid":"{env:BAD-NAME}"}');
            writeFileSync(join(home, "extensions.json"), '{"token":"{env:OTHER_TOKEN}"}');
            const runShell: ShellRunner = async (options) => {
                command = options.command;
                const child = Bun.spawn(["/bin/sh", "-c", command], {
                    env: { PATH: "/usr/bin:/bin", LANG: "C", CROW_API_KEY: secret, CROW_TOKEN: "shell-token", OTHER_TOKEN: "literal '$=` value", UNRELATED: excluded, BAD_API_KEY: "bad\nvalue", CR_API_KEY: "bad\rvalue", EMPTY_API_KEY: "" },
                    stdout: "pipe", stderr: "pipe",
                });
                wire = await new Response(child.stdout).text();
                const error = await new Response(child.stderr).text();
                const code = await child.exited;
                expect(code === 0 && error === "").toBe(true);
                return wire;
            };
            const source = { PATH: "/usr/bin", CROW_TOKEN: "inherited", EMPTY_API_KEY: "" };
            const environment = await loginShellEnvironment(source, { home, shell: "/fake/sh", runShell, log: (message) => messages.push(message) });
            expect(environment.CROW_API_KEY === secret).toBe(true);
            expect(environment.CROW_TOKEN).toBe("inherited");
            expect(environment.OTHER_TOKEN).toBe("literal '$=` value");
            expect(environment.EMPTY_API_KEY).toBe("");
            expect(wire.includes(excluded)).toBe(false);
            expect(wire.includes("bad\nvalue")).toBe(false);
            expect(environment.CR_API_KEY === "bad\rvalue").toBe(true);
            expect(command.includes(secret) || command.includes(excluded) || messages.join().includes(secret)).toBe(false);
            expect(seededHostEnvironmentNames(home, environment)).toEqual(["CROW_API_KEY", "CROW_TOKEN", "CR_API_KEY", "LANG", "OTHER_TOKEN", "PATH"]);
            seedHostEnvironmentFile(home, environment);
            expect(statSync(hostEnvironmentPath(home)).mode & 0o777).toBe(0o600);
            expect(() => seedHostEnvironmentFile(home, { CROW_API_KEY: "changed" })).toThrow();
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("seed names retain terminal value rules", () => {
        const home = mkdtempSync(join(tmpdir(), "vera-shell-names-"));
        try {
            const names = seededHostEnvironmentNames(home, { GOOD_API_KEY: "value", "BAD-NAME_API_KEY": "value", CR_API_KEY: "bad\rvalue", LF_API_KEY: "bad\nvalue", NUL_API_KEY: "bad\0value" });
            expect(names).toEqual(["BAD-NAME_API_KEY", "CR_API_KEY", "GOOD_API_KEY", "NUL_API_KEY"]);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("drops bad entries without logging a fixture secret on failure", async () => {
        const secret = "fixture-crow-secret-2288";
        const messages: string[] = [];
        const framed = `${markers.start}/bin${markers.separator}BAD_API_KEY\0bad\nvalue\0GOOD_API_KEY\0safe\0NOPE\0ignored\0${markers.end}`;
        expect(parseLoginShellOutput(framed, markers)).toEqual({ PATH: "/bin", GOOD_API_KEY: "safe" });
        let escaped = "";
        try {
            await loginShellEnvironment({ PATH: "/bin" }, {
                shell: "/fake/sh", log: (message) => messages.push(message),
                runShell: async () => { throw new Error(secret); },
            });
        } catch (error) {
            escaped = String(error);
        }
        expect((messages.join() + escaped).includes(secret)).toBe(false);
        expect(messages).toHaveLength(1);
    });

    test("keeps a valid path when shell fields are malformed", () => {
        expect(parseLoginShellOutput(`${markers.start}/opt/crow/bin${markers.separator}CROW_API_KEY\0partial${markers.end}`, markers)).toEqual({ PATH: "/opt/crow/bin" });
        expect(parseLoginShellOutput(`${markers.start}/opt/crow/bin${markers.separator}CROW_API_KEY\0`, markers)).toBeUndefined();
    });

    test("missing awk retains the login shell path", async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-shell-no-awk-"));
        try {
            const result = await loginShellEnvironment({ PATH: "/old" }, {
                shell: "/bin/sh", home,
                runShell: async (options) => {
                    const child = Bun.spawn(["/bin/sh", "-i", "-l", "-c", options.command.replace("/usr/bin/awk", "/not-present/awk")], {
                        env: { HOME: home, ZDOTDIR: home, PATH: "/usr/bin:/bin" }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
                    });
                    const [stdout, , code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
                    if (code !== 0) throw new Error("shell failed");
                    return stdout;
                },
            });
            expect(result.PATH).not.toBe("/old");
            expect(result.PATH?.startsWith("/")).toBe(true);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    for (const [shell, startup] of [["/bin/sh", ".profile"], ["/bin/bash", ".bash_profile"], ["/bin/zsh", ".zprofile"]]) {
        test.skipIf(!existsSync(shell!))(`generated command works under ${shell}`, async () => {
            const home = mkdtempSync(join(tmpdir(), "vera-shell-isolated-"));
            const secret = "fixture-shell-secret-1937";
            const messages: string[] = [];
            try {
                writeFileSync(join(home, "config.json"), '{"token":"{env:CROW_TOKEN}"}');
                writeFileSync(join(home, startup!), `export CROW_API_KEY='${secret}'\nexport CROW_TOKEN='shell-token'\nPATH=/opt/crow/bin:"$PATH"\nexport PATH\n`);
                const result = await loginShellEnvironment({ HOME: home, ZDOTDIR: home, PATH: "/usr/bin:/bin" }, {
                    shell, home, log: (message) => messages.push(message),
                });
                expect(result.PATH?.startsWith("/opt/crow/bin:")).toBe(true);
                expect(result.CROW_API_KEY === secret).toBe(true);
                expect(result.CROW_TOKEN === "shell-token").toBe(true);
                expect(messages.join().includes(secret)).toBe(false);
            } finally {
                rmSync(home, { recursive: true, force: true });
            }
        });
    }

    test("empty inherited seed values use shell values", async () => {
        const runner: ShellRunner = async ({ command }) => {
            const tokens = [...command.matchAll(/'(__vera_[^']+)'/g)].map((match) => match[1]);
            return `${tokens[0]}/bin${tokens[1]}LANG\0C\0CROW_API_KEY\0shell-key\0${tokens[2]}`;
        };
        const result = await loginShellEnvironment({ LANG: "", CROW_API_KEY: "" }, { shell: "/fake/sh", runShell: runner });
        expect(result.LANG).toBe("C");
        expect(result.CROW_API_KEY).toBe("shell-key");
    });

    test("terminal seed uses configured lookups and retains original value rules", () => {
        const home = mkdtempSync(join(tmpdir(), "vera-seed-lookup-"));
        try {
            writeFileSync(join(home, "config.json"), '{"token":"{env:CROW_TOKEN}"}');
            const source = new Proxy({ path: "/bin", crow_token: "found", CR_API_KEY: "a\rb", NUL_API_KEY: "a\0b", LF_API_KEY: "a\nb", "BAD-NAME_API_KEY": "value" }, {
                get(target, property) {
                    if (typeof property !== "string") return Reflect.get(target, property);
                    const key = Object.keys(target).find((name) => name.toLowerCase() === property.toLowerCase());
                    return key === undefined ? undefined : Reflect.get(target, key);
                },
            });
            expect(seededHostEnvironmentNames(home, source)).toEqual(["BAD-NAME_API_KEY", "CROW_TOKEN", "CR_API_KEY", "NUL_API_KEY", "PATH"]);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    test("generated command has no history expansion characters", async () => {
        let command = "";
        await loginShellEnvironment({}, { shell: "/fake/tcsh", runShell: async (options) => { command = options.command; return fake("/bin")(options); } });
        expect(command.includes("!")).toBe(false);
    });

    test("@core parses bounded framed values and rejects malformed PATH", () => {
        expect(parseLoginShellOutput(output("relative:/usr/bin", "en_US.UTF-8"), markers)).toEqual({ PATH: "relative:/usr/bin", LANG: "en_US.UTF-8" });
        for (const text of ["missing", output(""), output("relative:other"), output("/bin\n/other"), output("/bin").replace(markers.end, ""), output("/bin") + "x".repeat(LOGIN_SHELL_OUTPUT_LIMIT)]) {
            expect(parseLoginShellOutput(text, markers)).toBeUndefined();
        }
        expect(parseLoginShellOutput(output("/bin", "bad\nvalue"), markers)).toEqual({ PATH: "/bin" });
        expect(parseLoginShellOutput(`${markers.start}/bin${markers.separator}BROKEN\0${markers.end}`, markers)).toEqual({ PATH: "/bin" });
        expect(parseLoginShellOutput(output("/opt/crow/bin:/usr/bin", "C"), markers)).toEqual({ PATH: "/opt/crow/bin:/usr/bin", LANG: "C" });
    });

    test("preserves source and existing LANG, and adds absent LANG", async () => {
        const source = { PATH: "/old", LANG: "C", OTHER: "value" };
        expect(await loginShellEnvironment(source, { shell: "/bin/sh", runShell: fake("/new", "en_US.UTF-8") })).toEqual({ ...source, PATH: "/new" });
        expect(source.PATH).toBe("/old");
        expect(await loginShellEnvironment({ OTHER: "value" }, { shell: "/bin/sh", runShell: fake("/new", "C.UTF-8") })).toEqual({ OTHER: "value", PATH: "/new", LANG: "C.UTF-8" });
        expect(await loginShellEnvironment({ LANG: "" }, { shell: "/bin/sh", runShell: fake("/new", "C") })).toEqual({ PATH: "/new", LANG: "C" });
    });

    test("joins fish PATH list entries before framing", async () => {
        let command = "";
        const runShell: ShellRunner = async (options) => {
            command = options.command;
            return fake("/opt/crow/bin:/usr/bin", "C")(options);
        };
        expect((await loginShellEnvironment({}, { shell: "/usr/local/bin/fish", runShell })).PATH).toBe("/opt/crow/bin:/usr/bin");
        expect(command).toContain("(string join ':' -- $PATH)");
    });

    test("fallback never logs values and enforces output cap", async () => {
        const messages: string[] = [];
        const source = { PATH: "/private" };
        const result = await loginShellEnvironment(source, { shell: "/bin/sh", log: (message) => messages.push(message), runShell: async () => "x".repeat(LOGIN_SHELL_OUTPUT_LIMIT + 1) });
        expect(result).toEqual(source);
        expect(result).not.toBe(source);
        expect(messages.join()).not.toContain("/private");
        expect(messages.length).toBe(1);
    });

    test("a shell failure or malformed frame falls back without exposing values", async () => {
        for (const runner of [async () => { throw new Error("private shell failure"); }, async () => "bad frame"]) {
            const messages: string[] = [];
            const source = { PATH: "/old" };
            expect(await loginShellEnvironment(source, { runShell: runner, log: (message) => messages.push(message) })).toEqual(source);
            expect(messages).toHaveLength(1);
            expect(messages[0]).not.toContain("private");
            expect(messages[0]).not.toContain("/old");
        }
    });

    test("abort prevents a runner from starting and interrupts an uncooperative runner", async () => {
        const controller = new AbortController();
        let calls = 0;
        const runner: ShellRunner = async () => { calls++; return new Promise(() => {}); };
        controller.abort();
        expect(await loginShellEnvironment({ PATH: "/old" }, { signal: controller.signal, runShell: runner })).toEqual({ PATH: "/old" });
        expect(calls).toBe(0);
        const active = new AbortController();
        const pending = loginShellEnvironment({ PATH: "/old" }, { signal: active.signal, runShell: runner });
        active.abort();
        expect(await pending).toEqual({ PATH: "/old" });
        expect(calls).toBe(1);
    });

    test("times out an uncooperative runner", async () => {
        let signal: AbortSignal | undefined;
        const messages: string[] = [];
        const start = Date.now();
        const result = await loginShellEnvironment({ PATH: "/old" }, { log: (message) => messages.push(message), runShell: async (options) => { signal = options.signal; return new Promise(() => {}); } });
        expect(result.PATH).toBe("/old");
        expect(signal?.aborted).toBe(true);
        expect(messages).toHaveLength(1);
        expect(messages[0]).not.toContain("/old");
        expect(Date.now() - start).toBeLessThan(4500);
    }, 5000);

    test("bounds a real shell probe when a background job holds its pipes", async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-shell-test-"));
        const startup = join(home, "startup");
        const started = join(home, "started");
        const completed = join(home, "completed");
        const source = { HOME: home, ENV: startup, PATH: "/bin:/usr/bin" };
        writeFileSync(startup, '(printf started > "$HOME/started"; /bin/sleep 6; printf completed > "$HOME/completed") &\n');
        const start = Date.now();
        try {
            const result = await loginShellEnvironment(source, { shell: "/bin/sh" });
            const elapsed = Date.now() - start;
            expect(readFileSync(started, "utf8")).toBe("started");
            expect(result).toEqual(source);
            expect(elapsed).toBeGreaterThanOrEqual(2900);
            expect(elapsed).toBeLessThan(5500);
            expect(existsSync(completed)).toBe(false);
        } finally {
            while (!existsSync(completed) && Date.now() - start < 9000) await Bun.sleep(100);
            try {
                expect(readFileSync(completed, "utf8")).toBe("completed");
            } finally {
                rmSync(home, { recursive: true, force: true });
            }
        }
    }, 11000);

    test("reads an isolated interactive shell and seeds only PATH", async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-shell-test-"));
        try {
            const startup = join(home, "startup");
            writeFileSync(startup, "echo startup-noise\nPATH=/isolated/bin:$PATH\nexport PATH\n");
            const env = await loginShellEnvironment({ HOME: home, ENV: startup, PATH: "/bin:/usr/bin" }, { shell: "/bin/sh" });
            expect(env.PATH).toContain("/isolated/bin");
            const veraHome = join(home, "vera");
            seedHostEnvironmentFile(veraHome, env);
            const pathLines = readFileSync(hostEnvironmentPath(veraHome), "utf8").split("\n").filter((line) => line.startsWith("PATH="));
            expect(pathLines).toEqual([`PATH=${env.PATH}`]);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});

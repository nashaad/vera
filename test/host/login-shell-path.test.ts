import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostEnvironmentPath, seedHostEnvironmentFile } from "../../src/host/host-environment.ts";
import { LOGIN_SHELL_OUTPUT_LIMIT, loginShellEnvironment, parseLoginShellOutput, type ShellRunner } from "../../src/host/login-shell-path.ts";

const markers = { start: "<start>", separator: "<separator>", end: "<end>" };
const output = (path: string, lang = "") => `noise${markers.start}${path}${markers.separator}${lang}${markers.end}noise`;
const fake = (path: string, lang = ""): ShellRunner => async ({ command }) => {
    const tokens = [...command.matchAll(/'(__vera_[^']+)'/g)].map((match) => match[1]);
    return `startup noise${tokens[0]}${path}${tokens[1]}${lang}${tokens[2]}trailing noise`;
};

describe("login shell environment", () => {
    test("@core parses bounded framed values and rejects malformed PATH", () => {
        expect(parseLoginShellOutput(output("relative:/usr/bin", "en_US.UTF-8"), markers)).toEqual({ PATH: "relative:/usr/bin", LANG: "en_US.UTF-8" });
        for (const text of ["missing", output(""), output("relative:other"), output("/bin\n/other"), output("/bin").replace(markers.end, ""), output("/bin") + "x".repeat(LOGIN_SHELL_OUTPUT_LIMIT)]) {
            expect(parseLoginShellOutput(text, markers)).toBeUndefined();
        }
        expect(parseLoginShellOutput(output("/bin", "bad\nvalue"), markers)).toBeUndefined();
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

    test("a shell failure or multiline value falls back without exposing values", async () => {
        for (const runner of [async () => { throw new Error("private shell failure"); }, fake("/new", "bad\nlang")]) {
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

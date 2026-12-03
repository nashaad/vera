import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { DEFAULT_HOST_PATH, hostLaunchEnvironment } from "../../src/host/host-environment.ts";

test("@core POSIX host environment retains its previous output", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-posix-env-"));
    try {
        mkdirSync(join(home, "machine"));
        writeFileSync(join(home, "machine", "env"), "CUSTOM=value\n");
        const source = { HOME: "/crow", TMPDIR: "/temp", UNRELATED: "excluded" };
        const user = userInfo();
        const expected = { HOME: source.HOME || homedir(), USER: user.username, LOGNAME: user.username, SHELL: user.shell ?? "/bin/sh", TMPDIR: source.TMPDIR || tmpdir(), PATH: DEFAULT_HOST_PATH, CUSTOM: "value" };
        for (const platform of ["darwin", "linux"] as const) {
            expect(JSON.stringify(hostLaunchEnvironment(home, { source, platform }))).toBe(JSON.stringify(expected));
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

const names = ["SystemRoot", "windir", "SystemDrive", "ComSpec", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "USERDOMAIN", "APPDATA", "LOCALAPPDATA", "ProgramData", "ALLUSERSPROFILE", "PUBLIC", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "TEMP", "TMP", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "COMPUTERNAME"];

test("@core Windows host environment retains only named system variables and file entries", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-win-env-"));
    try {
        mkdirSync(join(home, "machine"));
        writeFileSync(join(home, "machine", "env"), "userprofile=override\nProgramFiles(x86)=override-x86\nCUSTOM=file\n");
        const source: NodeJS.ProcessEnv = { HOME: "home", USER: "user", LOGNAME: "log", TMPDIR: "tmp", SHELL: "shell", UNRELATED: "secret", PATH: "launcher-path" };
        for (const name of names) source[name.toUpperCase()] = `value-${name}`;
        source.SYSTEMROOT = "C:\\Windows";
        const env = hostLaunchEnvironment(home, { source, platform: "win32" });
        for (const name of names.filter((value) => value !== "USERPROFILE" && value !== "ProgramFiles(x86)")) {
            expect(env[name]).toBe(name === "SystemRoot" ? "C:\\Windows" : `value-${name}`);
        }
        expect(env.userprofile).toBe("override");
        expect(env.USERPROFILE).toBeUndefined();
        expect(env["ProgramFiles(x86)"]).toBe("override-x86");
        expect(env.CUSTOM).toBe("file");
        expect(env.UNRELATED).toBeUndefined();
        expect(env.SHELL).toBeUndefined();
        expect(env.PATH).toBe("C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem");
        writeFileSync(join(home, "machine", "env"), "Path=custom-path\n");
        const overridden = hostLaunchEnvironment(home, { source, platform: "win32" });
        expect(overridden.Path).toBe("custom-path");
        expect(overridden.PATH).toBeUndefined();
        writeFileSync(join(home, "machine", "env"), "systemroot=D:\\System\n");
        expect(hostLaunchEnvironment(home, { source, platform: "win32" }).PATH).toBe("D:\\System\\System32;D:\\System;D:\\System\\System32\\Wbem");
        writeFileSync(join(home, "machine", "env"), "vera_home=elsewhere\n");
        expect(() => hostLaunchEnvironment(home, { source, platform: "win32" })).toThrow("set by the launcher");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

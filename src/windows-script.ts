import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { win32 } from "node:path";
import { resolveWindowsBash, windowsEnvironmentValue } from "./windows-shell.ts";

export interface WindowsScriptOptions {
    readonly platform?: NodeJS.Platform;
    readonly env?: NodeJS.ProcessEnv;
    readonly exists?: (path: string) => boolean;
    readonly firstLine?: (path: string) => string;
    readonly execPath?: string;
    readonly cwd?: string;
}

export function windowsScriptEnvironment(
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
): Record<string, string> {
    const result: Record<string, string> = {};
    if (platform !== "win32") return result;
    const allowed = new Set(["userprofile", "appdata", "localappdata", "pathext", "comspec", "systemroot", "temp", "tmp", "path"]);
    for (const [name, value] of Object.entries(env)) {
        if (allowed.has(name.toLowerCase()) && value !== undefined) result[name] = value;
    }
    return result;
}

function readFirstLine(path: string): string {
    const fd = openSync(path, "r");
    try {
        const buffer = Buffer.alloc(4096);
        const length = readSync(fd, buffer, 0, buffer.length, 0);
        return buffer.toString("utf8", 0, length).split(/\r?\n/, 1)[0] ?? "";
    } finally {
        closeSync(fd);
    }
}

function findProgram(name: string, env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | undefined {
    const extensions = (windowsEnvironmentValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";");
    const names = win32.extname(name) ? [name] : extensions.map((extension) => `${name}${extension}`);
    for (const directory of (windowsEnvironmentValue(env, "PATH") ?? "").split(";")) {
        if (!directory) continue;
        for (const candidate of names) {
            const path = win32.join(directory.replace(/^"|"$/g, ""), candidate);
            if (exists(path)) return path;
        }
    }
    return undefined;
}

const cmdMarker = Symbol("cmd argv");

function cmdArgv(script: string, args: readonly string[], env: NodeJS.ProcessEnv): string[] {
    const comspec = windowsEnvironmentValue(env, "ComSpec");
    if (!comspec) throw new Error(`Cannot launch ${script}: ComSpec is not set`);
    const values = [script, ...args];
    if (values.some((value) => /[\r\n"%!]/.test(value))) {
        throw new Error(`Cannot safely quote arguments for ${script}`);
    }
    const argv = [comspec, "/d", "/s", "/c", `"${values.map((value) => `"${value}"`).join(" ")}"`];
    Object.defineProperty(argv, cmdMarker, { value: true });
    return argv;
}

export function windowsScriptSpawnOptions(
    argv: readonly string[],
    platform: NodeJS.Platform = process.platform,
): { windowsVerbatimArguments?: true } {
    if (platform === "win32" && cmdMarker in argv) {
        return { windowsVerbatimArguments: true };
    }
    return {};
}

export function windowsScriptArgv(script: string, args: readonly string[], options: WindowsScriptOptions = {}): string[] {
    const platform = options.platform ?? process.platform;
    if (platform !== "win32") return [script, ...args];
    const env = options.env ?? process.env;
    const checkExists = options.exists ?? existsSync;
    const exists = (path: string): boolean => checkExists(
        options.cwd !== undefined && !win32.isAbsolute(path) ? win32.resolve(options.cwd, path) : path,
    );
    if (win32.dirname(script) === ".") script = findProgram(script, env, exists) ?? script;
    const extension = win32.extname(script).toLowerCase();
    if (extension === ".exe" || extension === ".com") return [script, ...args];
    if (extension === ".cmd" || extension === ".bat") {
        if (!exists(script)) {
            const error = new Error(`ENOENT: no such file or directory, spawn '${script}'`) as NodeJS.ErrnoException;
            error.code = "ENOENT";
            error.path = script;
            throw error;
        }
        return cmdArgv(script, args, env);
    }
    const bash = (): string => {
        const path = resolveWindowsBash(platform, env, exists);
        if (path === undefined) throw new Error(`Git for Windows is needed to run ${script}`);
        return path;
    };
    const line = (options.firstLine ?? readFirstLine)(script);
    if (line.startsWith("#!")) {
        const words = line.slice(2).trim().split(/\s+/);
        let program = words.shift() ?? "";
        if (win32.basename(program).toLowerCase() === "env") {
            if (words[0] === "-S") words.shift();
            program = words.shift() ?? "";
        }
        const name = win32.basename(program.replaceAll("/", "\\")).toLowerCase();
        if (name === "sh" || name === "bash" || name === "sh.exe" || name === "bash.exe") {
            return [bash(), ...words, script, ...args];
        }
        const found = findProgram(program, env, exists);
        if (found === undefined) throw new Error(`Cannot find interpreter ${program} for ${script}`);
        if ([".cmd", ".bat"].includes(win32.extname(found).toLowerCase())) return cmdArgv(found, [...words, script, ...args], env);
        return [found, ...words, script, ...args];
    }
    if (extension === ".sh") return [bash(), script, ...args];
    if ([".js", ".mjs", ".ts"].includes(extension)) return [options.execPath ?? process.execPath, script, ...args];
    if (extension === ".py") {
        const python = findProgram("python", env, exists);
        if (python !== undefined) return [python, script, ...args];
    }
    throw new Error(`Cannot launch script ${script}`);
}

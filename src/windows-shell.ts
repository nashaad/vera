import { existsSync } from "node:fs";
import { win32 } from "node:path";

export function windowsEnvironmentValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const key = Object.keys(env).find((entry) => entry.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : env[key];
}

export function resolveWindowsBash(
    platform: NodeJS.Platform = process.platform,
    env: NodeJS.ProcessEnv = process.env,
    exists: (path: string) => boolean = existsSync,
): string | undefined {
    if (platform !== "win32") return undefined;
    const candidates: string[] = [];
    for (const [name, suffix] of [
        ["ProgramFiles", "Git\\bin\\bash.exe"],
        ["ProgramFiles(x86)", "Git\\bin\\bash.exe"],
        ["LOCALAPPDATA", "Programs\\Git\\bin\\bash.exe"],
    ] as const) {
        const root = windowsEnvironmentValue(env, name);
        if (root) candidates.push(win32.join(root, suffix));
    }
    const systemRoot = windowsEnvironmentValue(env, "SystemRoot");
    const systemBash = systemRoot === undefined ? undefined : win32.join(systemRoot, "System32", "bash.exe").toLowerCase();
    const path = windowsEnvironmentValue(env, "PATH") ?? "";
    for (const directory of path.split(";")) {
        if (directory.trim() === "") continue;
        const candidate = win32.join(directory.replace(/^"|"$/g, ""), "bash.exe");
        if (candidate.toLowerCase() !== systemBash) candidates.push(candidate);
    }
    return candidates.find(exists);
}

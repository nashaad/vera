import { lstat, mkdir, stat } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";

export async function prepareSkillsFolder(home: string, scope: unknown, workspace: unknown): Promise<string | undefined> {
    if (scope !== "home" && scope !== "folder") return undefined;
    const root = scope === "home" ? home : workspace;
    if (typeof root !== "string" || root.includes("\0") || !isAbsolute(root) || normalize(root) !== root) return undefined;
    try {
        if (!(await stat(root)).isDirectory()) return undefined;
        let current = root;
        for (const part of scope === "home" ? ["skills"] : [".vera", "skills"]) {
            current = join(current, part);
            try {
                await mkdir(current);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            }
            const entry = await lstat(current);
            if (!entry.isDirectory() || entry.isSymbolicLink()) return undefined;
        }
        return current;
    } catch {
        return undefined;
    }
}

import { existsSync } from "node:fs";
import { join } from "node:path";

export function buildNotesPage(sourceRoot: string, destination: string): void {
    if (!existsSync(join(sourceRoot, "extensions", "notes", "vera.extension.json"))) return;
    const cwd = join(sourceRoot, "dev", "notes-preview");
    const steps = existsSync(join(cwd, "node_modules", "esbuild"))
        ? [] : [["install", "--frozen-lockfile"]];
    for (const args of [...steps, ["build-preview.ts", destination]]) {
        const result = Bun.spawnSync([process.execPath, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
        if (result.exitCode !== 0) throw new Error(result.stderr.toString() || "Notes editor build failed");
    }
}

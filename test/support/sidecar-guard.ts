import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export async function buildTestSidecarGuard(): Promise<{ path: string; cleanup(): Promise<void> }> {
    const directory = await mkdtemp(join(tmpdir(), "vera-test-guard-"));
    const path = join(directory, process.platform === "win32" ? "guard.exe" : "guard");
    try {
        const build = Bun.spawn(["go", "build", "-o", path, "./cmd/vera-sidecar-guard"], {
            cwd: fileURLToPath(new URL("../../go/", import.meta.url)),
            stdout: "ignore",
            stderr: "pipe",
        });
        const stderr = await new Response(build.stderr).text();
        const code = await build.exited;
        if (code !== 0) throw new Error(`guard build failed (${code}): ${stderr}`);
        return { path, cleanup: () => rm(directory, { recursive: true, force: true }) };
    } catch (error) {
        await rm(directory, { recursive: true, force: true });
        throw error;
    }
}

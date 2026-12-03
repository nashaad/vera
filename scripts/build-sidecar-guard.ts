import { chmodSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sidecarGuardRelativePath } from "../src/sidecar-guard-path.ts";

export function sidecarGuardTarget(platform: string, arch: string): { goos: string; goarch: string } {
    const platforms: Readonly<Record<string, string>> = { darwin: "darwin", linux: "linux", win32: "windows" };
    const architectures: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };
    const goos = platforms[platform];
    const goarch = architectures[arch];
    if (goos === undefined || goarch === undefined) {
        throw new Error(`Unsupported sidecar guard target: ${platform}-${arch}`);
    }
    return { goos, goarch };
}

export function buildSidecarGuard(sourceRoot: string, outputRoot: string, platform: string, arch: string): string {
    const { goos, goarch } = sidecarGuardTarget(platform, arch);
    const output = join(outputRoot, sidecarGuardRelativePath(platform, arch));
    mkdirSync(dirname(output), { recursive: true });
    let result: ReturnType<typeof Bun.spawnSync>;
    try {
        result = Bun.spawnSync(["go", "build", "-o", output, "./cmd/vera-sidecar-guard"], {
            cwd: join(sourceRoot, "go"),
            env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: "0" },
            stdout: "pipe",
            stderr: "pipe",
        });
    } catch (error) {
        throw new Error(`Could not build sidecar guard for ${platform}-${arch}: ${String(error)}`);
    }
    if (result.exitCode !== 0) {
        throw new Error(`Could not build sidecar guard for ${platform}-${arch}: ${(result.stderr ?? Buffer.alloc(0)).toString().trim()}`);
    }
    if (!statSync(output).isFile() || statSync(output).size === 0) {
        throw new Error(`Built sidecar guard is missing or empty: ${output}`);
    }
    if (platform !== "win32") chmodSync(output, 0o755);
    return output;
}

if (import.meta.main) {
    const root = resolve(import.meta.dir, "..");
    console.log(buildSidecarGuard(root, root, process.platform, process.arch));
}

import { chmodSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { audioInputRelativePath, audioInputTarget } from "../extensions/voice/audio-input-path.ts";

// Builds the terminal's audio capture helper. It is pure Go, so it cross-compiles
// without a C toolchain to every platform Vera ships.
export function buildAudioHelper(sourceRoot: string, outputRoot: string, platform: string, arch: string): string {
    const { goos, goarch } = audioInputTarget(platform, arch);
    const output = join(outputRoot, audioInputRelativePath(platform, arch));
    mkdirSync(dirname(output), { recursive: true });
    let result: ReturnType<typeof Bun.spawnSync>;
    try {
        result = Bun.spawnSync(["go", "build", "-trimpath", "-ldflags=-s -w", "-o", output, "."], {
            cwd: join(sourceRoot, "extensions", "voice", "capture"),
            env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: "0" },
            stdout: "pipe",
            stderr: "pipe",
        });
    } catch (error) {
        throw new Error(`Could not build vera-audio for ${platform}-${arch}: ${String(error)}`);
    }
    if (result.exitCode !== 0) {
        throw new Error(`Could not build vera-audio for ${platform}-${arch}: ${(result.stderr ?? Buffer.alloc(0)).toString().trim()}`);
    }
    if (!statSync(output).isFile() || statSync(output).size === 0) {
        throw new Error(`Built vera-audio is missing or empty: ${output}`);
    }
    if (platform !== "win32") chmodSync(output, 0o755);
    return output;
}

if (import.meta.main) {
    const root = resolve(import.meta.dir, "..");
    console.log(buildAudioHelper(root, root, process.platform, process.arch));
}

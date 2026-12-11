import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { airlockInstallPath, airlockStateDirectory, type AirlockInstall } from "./manager.ts";

/**
 * `vera install airlock`: puts Lima, the Airlock binaries and the baked guest
 * image under ~/.vera/airlock and records them. Vera works without any of it.
 */

export const LIMA_VERSION = "2.3.1";

// Pinned, so a changed release asset fails the install instead of running.
const LIMA_SHA256: Readonly<Record<string, string>> = {
    "Darwin-arm64.tar.gz": "79d2b6c357cfd1c4a93ead440d7f545c5b5e159d1c2090c4a2b418cfa4198bc1",
    "Darwin-x86_64.tar.gz": "56a2c9f6a78267d333ebd48da3e254898dc5dce81eb16757e8908404de909baf",
    "Linux-aarch64.tar.gz": "95860913c46c8e6be92c56fa12e878fd81d37f072edae4456bde10433146e1fc",
    "Linux-x86_64.tar.gz": "7689effbf7725295236084c620d8f6c53e3a5a8d262f14c92fd2e19459e51f13",
    "Windows-AMD64.zip": "bb57e0ef6951796ffa0e49adf5309877d9325f9ad4a02bf585737653fdf5529f",
    "Windows-ARM64.zip": "3c7c9c27c3a7464b2a97df1862a40fec7d8c7eec51ef6f61eafe22306059b01d",
};

export interface InstallAirlockOptions {
    /** The baked guest image: a local path or an https URL. */
    readonly image?: string;
    /** Expected sha256 of the image, checked when given. */
    readonly imageSha256?: string;
    /** Use this limactl instead of downloading Lima. */
    readonly limactl?: string;
    /** The Vera source or release root that holds go/. */
    readonly root: string;
    readonly report: (line: string) => void;
}

export function limaAsset(platform: NodeJS.Platform, arch: string): string {
    const os = platform === "darwin" ? "Darwin" : platform === "win32" ? "Windows" : "Linux";
    const cpu = platform === "win32"
        ? (arch === "arm64" ? "ARM64" : "AMD64")
        : (arch === "arm64" ? (platform === "darwin" ? "arm64" : "aarch64") : "x86_64");
    return `${os}-${cpu}.${platform === "win32" ? "zip" : "tar.gz"}`;
}

async function sha256File(path: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest("hex");
}

async function download(url: string, target: string): Promise<void> {
    const response = await fetch(url);
    if (!response.ok || response.body === null) {
        throw new Error(`Download failed (${response.status}): ${url}`);
    }
    const partial = `${target}.partial`;
    await Bun.write(partial, response);
    renameSync(partial, target);
}

function run(argv: readonly string[], cwd?: string, env?: Record<string, string>): void {
    const result = Bun.spawnSync([...argv], {
        cwd,
        env: { ...process.env, ...env },
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0) {
        throw new Error(`${argv[0]} failed: ${result.stderr.toString().trim()}`);
    }
}

async function installLima(stateDir: string, report: (line: string) => void): Promise<string> {
    const asset = limaAsset(process.platform, process.arch);
    const expected = LIMA_SHA256[asset];
    if (expected === undefined) throw new Error(`No Lima build for ${process.platform}-${process.arch}`);
    const limaDir = join(stateDir, `lima-${LIMA_VERSION}`);
    const limactl = join(limaDir, "bin", process.platform === "win32" ? "limactl.exe" : "limactl");
    if (existsSync(limactl)) return limactl;
    mkdirSync(limaDir, { recursive: true });
    const archive = join(stateDir, `lima-${LIMA_VERSION}-${asset}`);
    report(`Downloading Lima ${LIMA_VERSION}...`);
    await download(`https://github.com/lima-vm/lima/releases/download/v${LIMA_VERSION}/lima-${LIMA_VERSION}-${asset}`, archive);
    const actual = await sha256File(archive);
    if (actual !== expected) {
        rmSync(archive, { force: true });
        throw new Error(`Lima download does not match its pinned checksum (${actual})`);
    }
    run(asset.endsWith(".zip") ? ["tar", "-xf", archive, "-C", limaDir] : ["tar", "-xzf", archive, "-C", limaDir]);
    rmSync(archive, { force: true });
    if (!existsSync(limactl)) throw new Error(`Lima archive did not contain ${limactl}`);
    return limactl;
}

function goArch(arch: string): string {
    return arch === "arm64" ? "arm64" : "amd64";
}

/**
 * Finds the Airlock binaries in a release (go/bin/airlock/...), or builds
 * them from source when the root is a checkout with Go installed.
 */
function installBinaries(root: string, stateDir: string, report: (line: string) => void): { binary: string; guestBin: string } {
    const binDir = join(stateDir, "bin");
    const guestBin = join(stateDir, "guest");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(guestBin, { recursive: true });
    const exe = process.platform === "win32" ? ".exe" : "";
    const hostName = `vera-airlock${exe}`;
    const packed = join(root, "go", "bin", "airlock");
    const packedHost = join(packed, `${process.platform}-${process.arch}`, hostName);
    if (existsSync(packedHost)) {
        copyFileSync(packedHost, join(binDir, hostName));
        for (const arch of ["amd64", "arm64"]) {
            const name = `vera-airlock-guest-linux-${arch}`;
            if (existsSync(join(packed, name))) copyFileSync(join(packed, name), join(guestBin, name));
        }
    } else if (existsSync(join(root, "go", "go.mod"))) {
        report("Building Airlock binaries from source...");
        const goDir = join(root, "go");
        run(["go", "build", "-o", join(binDir, hostName), "./cmd/vera-airlock"], goDir, { CGO_ENABLED: "0" });
        for (const arch of ["amd64", "arm64"]) {
            run(["go", "build", "-o", join(guestBin, `vera-airlock-guest-linux-${arch}`), "./cmd/vera-airlock-guest"], goDir, {
                CGO_ENABLED: "0", GOOS: "linux", GOARCH: arch,
            });
        }
    } else {
        throw new Error("This Vera build has no Airlock binaries.");
    }
    if (process.platform !== "win32") {
        chmodSync(join(binDir, hostName), 0o755);
        for (const arch of ["amd64", "arm64"]) {
            const path = join(guestBin, `vera-airlock-guest-linux-${arch}`);
            if (existsSync(path)) chmodSync(path, 0o755);
        }
    }
    const native = join(guestBin, `vera-airlock-guest-linux-${goArch(process.arch)}`);
    if (!existsSync(native)) throw new Error(`Missing guest agent ${native}`);
    return { binary: join(binDir, hostName), guestBin };
}

async function installImage(
    source: string,
    expectedSha: string | undefined,
    stateDir: string,
    report: (line: string) => void,
): Promise<string> {
    const imagesDir = join(stateDir, "images");
    mkdirSync(imagesDir, { recursive: true });
    const target = join(imagesDir, `airlock-${goArch(process.arch)}.qcow2`);
    const staging = `${target}.new`;
    if (/^https:\/\//.test(source)) {
        report("Downloading the Airlock guest image...");
        await download(source, staging);
    } else if (/^[a-z]+:\/\//i.test(source)) {
        throw new Error("The guest image must be a local file or an https URL");
    } else {
        copyFileSync(resolve(source), staging);
    }
    if (expectedSha !== undefined) {
        const actual = await sha256File(staging);
        if (actual !== expectedSha.toLowerCase()) {
            rmSync(staging, { force: true });
            throw new Error(`Guest image checksum mismatch (${actual})`);
        }
    }
    renameSync(staging, target);
    return target;
}

export async function installAirlock(options: InstallAirlockOptions): Promise<AirlockInstall> {
    const stateDir = airlockStateDirectory();
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const imageSource = options.image ?? process.env.VERA_AIRLOCK_IMAGE;
    if (imageSource === undefined) {
        throw new Error(
            "No guest image yet. Pass --image <path or https URL> to a baked image "
                + "(build one with `vera-airlock bake`).",
        );
    }
    const limactl = options.limactl ?? Bun.which("limactl") ?? await installLima(stateDir, options.report);
    const { binary, guestBin } = installBinaries(options.root, stateDir, options.report);
    const image = await installImage(imageSource, options.imageSha256, stateDir, options.report);
    const install: AirlockInstall = { binary, guest_bin: guestBin, image, limactl, version: LIMA_VERSION };
    mkdirSync(dirname(airlockInstallPath()), { recursive: true });
    writeFileSync(airlockInstallPath(), `${JSON.stringify(install, null, 2)}\n`, { mode: 0o600 });
    options.report(`Airlock installed (${(statSync(image).size / 1e6).toFixed(0)} MB image).`);
    options.report('Turn it on with "airlock": { "enabled": true } in your Vera config.');
    return install;
}

/** Parses `vera install airlock [--image X] [--sha256 X] [--limactl X]`. */
export function parseInstallAirlockArgs(
    args: readonly string[],
): { image?: string; imageSha256?: string; limactl?: string } | { error: string } {
    const out: { image?: string; imageSha256?: string; limactl?: string } = {};
    for (let i = 0; i < args.length; i += 1) {
        const flag = args[i];
        const value = args[i + 1];
        if (value === undefined) return { error: `${flag} needs a value` };
        if (flag === "--image") out.image = value;
        else if (flag === "--sha256") out.imageSha256 = value;
        else if (flag === "--limactl") out.limactl = value;
        else return { error: `Unknown option ${flag}. Usage: vera install airlock [--image PATH|URL] [--sha256 HEX] [--limactl PATH]` };
        i += 1;
    }
    return out;
}

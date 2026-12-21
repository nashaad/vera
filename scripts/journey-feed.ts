import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SHELL_API } from "../clients/desktop/shell/bootstrap.ts";
import { parseDesktopPackageManifest, type DesktopPackageManifest } from "../src/release/desktop-package-manifest.ts";

// `versions` is newest first. A running app relaunches into an update only when its shell offers the API the
// update needs, so every version returned needs the same shell API as the newest one.
export function usableDesktopVersions(feedDir: string, versions: string[]): { versions: string[]; builds: Record<string, string> } {
    const packages = versions.flatMap((release) => {
        const manifest = readManifest(feedDir, release);
        return manifest !== undefined && manifest.shell_api <= SHELL_API ? [manifest] : [];
    });
    const usable = packages.filter((manifest) => manifest.shell_api === packages[0]?.shell_api);
    return {
        versions: usable.map((manifest) => manifest.desktop_version),
        builds: Object.fromEntries(usable.map((manifest) => [manifest.desktop_version, manifest.host_build_id])),
    };
}

// Undefined when the release has no desktop package for this machine or a broken one.
function readManifest(feedDir: string, release: string): DesktopPackageManifest | undefined {
    const archive = join(feedDir, `v${release}`, `vera-desktop-darwin-${process.arch}.tar.gz`);
    if (!existsSync(archive)) return undefined;
    try {
        const text = execFileSync("/usr/bin/tar", ["-xOzf", archive, "desktop-package.json"], {
            encoding: "utf8",
            maxBuffer: 1024 * 1024,
            stdio: ["ignore", "pipe", "ignore"],
        });
        const manifest = parseDesktopPackageManifest(text);
        return manifest.desktop_version === release ? manifest : undefined;
    } catch {
        return undefined;
    }
}

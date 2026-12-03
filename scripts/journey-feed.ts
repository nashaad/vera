import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseDesktopPackageManifest } from "../src/release/desktop-package-manifest.ts";

export function usableDesktopVersions(feedDir: string, versions: string[]): { versions: string[]; builds: Record<string, string> } {
    const builds: Record<string, string> = {};
    const usable = versions.filter((release) => {
        const archive = join(feedDir, `v${release}`, `vera-desktop-darwin-${process.arch}.tar.gz`);
        if (!existsSync(archive)) return false;
        try {
            const metadata = parseDesktopPackageManifest(execFileSync("/usr/bin/tar", ["-xOzf", archive, "desktop-package.json"], { encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
            if (metadata.desktop_version !== release || metadata.shell_api !== 1) return false;
            builds[release] = metadata.host_build_id;
            return true;
        } catch { return false; }
    });
    return { versions: usable, builds };
}

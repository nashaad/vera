import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export function searchHomeDirectory(): string {
    return (process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME) || homedir();
}

export function expandSearchSkipFolders(paths: readonly string[], home = searchHomeDirectory()): string[] {
    return paths.map((path) => path.startsWith("~/") ? join(home, path.slice(2)) : path);
}

export function defaultSearchSkipFolders(platform: NodeJS.Platform = process.platform, home = searchHomeDirectory()): string[] {
    const paths = ["~/.ssh", "~/.gnupg"];
    if (platform === "darwin") paths.push("~/Library", "~/Pictures/Photos Library.photoslibrary", "~/Music/Music");
    if (platform === "win32") paths.push("~/AppData", "~/iCloudDrive");
    if (platform === "linux") paths.push("~/.local/share/keyrings", "~/.mozilla", "~/.config/google-chrome", "~/.config/chromium");
    return expandSearchSkipFolders(paths, home);
}

export function effectiveSearchSkipFolders(paths: readonly string[] | undefined, platform: NodeJS.Platform = process.platform, home = searchHomeDirectory()): string[] {
    return paths === undefined ? defaultSearchSkipFolders(platform, home) : expandSearchSkipFolders(paths, home);
}

export function validSearchSkipFolders(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((path) =>
        typeof path === "string" && (path.startsWith("~/") || isAbsolute(path))
    );
}

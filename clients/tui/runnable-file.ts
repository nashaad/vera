import { statSync } from "node:fs";
import { dirname, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RUN_BY_MACOS = [
    ".action", ".app", ".applescript", ".command", ".fileloc", ".inetloc", ".mpkg", ".pkg", ".prefpane",
    ".scpt", ".scptd", ".terminal", ".tool", ".webloc", ".workflow",
];
const RUN_BY_WINDOWS = [
    ".bat", ".cmd", ".com", ".cpl", ".exe", ".hta", ".js", ".jse", ".lnk", ".msc", ".msi", ".pif", ".ps1",
    ".reg", ".scr", ".url", ".vbe", ".vbs", ".wsf", ".wsh",
];
const RUN_BY_BOTH = [".desktop", ".jar"];

/**
 * The address to open for a clicked link. The agent writes the link and may have
 * written the file, and opening a program runs it outside every permission check,
 * so a link to one opens its folder.
 */
export function linkToOpen(url: string, platform: NodeJS.Platform = process.platform): string {
    if (!url.toLowerCase().startsWith("file:")) return url;
    const path = fileURLToPath(url);
    return opensAsProgram(path, platform) ? pathToFileURL(dirname(path)).href : url;
}

function opensAsProgram(path: string, platform: NodeJS.Platform): boolean {
    // Windows ignores dots and spaces at the end of a name.
    const extension = extname(path.replace(/[\s./]+$/, "")).toLowerCase();
    if (RUN_BY_BOTH.includes(extension)) return true;
    if (platform === "win32") return RUN_BY_WINDOWS.includes(extension);
    if (platform === "darwin" && RUN_BY_MACOS.includes(extension)) return true;
    return extension === "" && isExecutableFile(path);
}

function isExecutableFile(path: string): boolean {
    try {
        const found = statSync(path);
        return found.isFile() && (found.mode & 0o111) !== 0;
    } catch {
        return false;
    }
}

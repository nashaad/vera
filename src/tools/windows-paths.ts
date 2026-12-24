// Windows opens some spellings as a different file from the one they name, or
// signs in to another computer to open them. The permission check cannot judge
// such a path by its text, so it treats the call as unknown.

import { resolve, sep } from "node:path";

/** `//server/share`. Opening one sends the user's Windows sign-in to the server. */
export function namesNetworkShare(
    path: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    return platform === "win32" && /^[\\/]{2}/.test(path);
}

/** Whether a file tool's path opens something other than what it spells. */
export function misleadsWindows(
    path: string,
    workspace: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (platform !== "win32") return false;
    if (namesNetworkShare(path, platform)) return !isInside(path, workspace);
    const parts = path.replace(/^[a-z]:/i, "").split(/[\\/]/);
    return parts.some((part) =>
        // `.env::$DATA` opens `.env`.
        part.includes(":")
        // `.env.` and `.git ` open `.env` and `.git`.
        || (/[. ]$/.test(part) && part !== "." && part !== "..")
        // The short names of `.git`, `.env` and `.vera`.
        || /^(?:git|env|vera)~\d/i.test(part)
    );
}

/** Whether a shell command spells a network share, quoted or not. */
export function commandNamesNetworkShare(
    command: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (platform !== "win32") return false;
    const unquoted = command.replaceAll("\\", "/").replace(/['"]/g, "");
    // A share starts a word. `https://host/` and `src//file/` do not match.
    return /(?:^|[\s=<>(,;|&])\/{2,}[\w.$-]+\//.test(unquoted);
}

function isInside(path: string, workspace: string): boolean {
    const root = resolve(workspace);
    const target = resolve(path);
    return target === root || target.startsWith(`${root}${sep}`);
}

import { realpathSync } from "node:fs";

// srt's rule for an open network. It also allows every Unix socket, and srt
// has no option that narrows it.
const OPEN_NETWORK_RULE = "; Network\n(allow network*)";

/**
 * Keeps a macOS command with an open network away from the sockets in Vera's
 * runtime folder: whoever reaches the host can start an agent outside the
 * sandbox. Returns undefined when the profile has no rule to narrow.
 */
export function denyVeraSockets(
    argv: readonly string[],
    folder: string,
): readonly string[] | undefined {
    const script = argv.at(-1) ?? "";
    // The command follows the profile in the same script, so the first match is
    // the profile's own.
    const found = script.indexOf(OPEN_NETWORK_RULE);
    if (found === -1) return undefined;
    const end = found + OPEN_NETWORK_RULE.length;
    // Seatbelt matches real paths. The last matching rule wins.
    const denials = [...new Set([folder, realPath(folder)])].map(denySocketsUnder).join("");
    return [
        ...argv.slice(0, -1),
        script.slice(0, end) + insideSingleQuotes(denials) + script.slice(end),
    ];
}

function denySocketsUnder(folder: string): string {
    return `\n(deny network-outbound (remote unix-socket (subpath ${JSON.stringify(folder)})))`;
}

// srt passes the profile as one single-quoted shell word.
function insideSingleQuotes(text: string): string {
    return text.replaceAll("'", `'"'"'`);
}

function realPath(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        return path;
    }
}

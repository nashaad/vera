import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";

import {
    type ConfigFileRead,
    type FileEditSave,
} from "../../ui/src/protocol/bridge.ts";
import { readEditableFile, saveEditableFile } from "./file-edit.ts";

// The renderer passes no path or name; this is the only file these calls reach.
const NAME = "config.json";

// Shown in the sheet header only; reads and writes use the full path.
function displayPath(path: string): string {
    const user = homedir();
    return path.startsWith(`${user}${sep}`) ? `~${path.slice(user.length)}` : path;
}

// Matches the loader: config.json is read with JSON.parse, and a top-level
// value that is not an object is refused by the config loader as well.
export function jsonObjectProblem(text: string): string | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return `It is not valid JSON (${message}).`;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return "The top level must be a JSON object, in braces.";
    }
    return undefined;
}

async function isAbsent(path: string): Promise<boolean> {
    try {
        await lstat(path);
        return false;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
}

export async function readConfigFile(home: string): Promise<ConfigFileRead> {
    const path = join(home, NAME);
    if (await isAbsent(path)) return { ok: false, reason: `${NAME} does not exist in this Vera home.` };
    const read = await readEditableFile(home, path);
    if (!read.ok) return read;
    return { ok: true, name: NAME, path: displayPath(path), text: read.text, revision: read.revision };
}

export async function saveConfigFile(
    home: string,
    revision: string,
    text: string,
    checkConfig: (text: string) => Promise<string | undefined>,
): Promise<FileEditSave> {
    const path = join(home, NAME);
    const problem = jsonObjectProblem(text) ?? await checkConfig(text);
    if (problem !== undefined) return { ok: false, kind: "error", reason: `${NAME} was not saved. ${problem.replaceAll(path, displayPath(path))}` };
    return saveEditableFile(home, path, revision, text);
}

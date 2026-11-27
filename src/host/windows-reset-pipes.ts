import { opendir } from "node:fs/promises";
import { existingWindowsPipeName, windowsPipeOccupied } from "./windows-pipe.ts";

const PIPE_ROOT = "\\\\.\\pipe\\";
const MAX_PIPE_ENTRIES = 100_000;

export type WindowsPipeLister = () => AsyncIterable<string>;

async function* listWindowsPipes(): AsyncIterable<string> {
    const directory = await opendir(PIPE_ROOT);
    for await (const entry of directory) yield entry.name;
}

export async function checkWindowsResetPipes(
    home: string,
    list: WindowsPipeLister = listWindowsPipes,
    occupied: (path: string) => Promise<boolean> = windowsPipeOccupied,
): Promise<string | undefined> {
    const hostPipe = existingWindowsPipeName(home, "host");
    if (hostPipe === undefined) return undefined;
    const prefix = hostPipe.slice(PIPE_ROOT.length, -"host".length);
    let count = 0;
    for await (const name of list()) {
        if (++count > MAX_PIPE_ENTRIES) throw new Error("pipe listing exceeded its limit");
        if (!name.startsWith(prefix)) continue;
        const path = PIPE_ROOT + name;
        if (await occupied(path)) return path;
    }
    return undefined;
}

// The host may only load a workspace file that the VM could not aim elsewhere.
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

import { secretFileRefusal } from "../secret-files.ts";
import { airlockOnInHome } from "./home-setting.ts";
import { airlockInstanceName, airlockStateDirectory } from "./state-paths.ts";

/** `path` is the symlink-free path to read or write. */
export type HostLoad = { readonly path: string } | { readonly refusal: string };

export function resolveHostLoad(path: string, workspace: string, airlockOn = airlockOnInHome()): HostLoad {
    const resolved = realPathOf(path);
    const secret = secretFileRefusal(resolved, path);
    if (secret !== undefined) return { refusal: secret };
    if (!airlockOn) return { path: resolved };
    const allowed = [workspace, ...lentFolders(workspace)].map(realPathOf);
    if (allowed.some((folder) => resolved === folder || resolved.startsWith(folder + sep))) {
        return { path: resolved };
    }
    return { refusal: `${path} leads outside the workspace, so it is not loaded while Airlock is on` };
}

// A file that does not exist yet resolves through its nearest existing folder.
function realPathOf(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        const parent = dirname(path);
        return parent === path ? resolve(path) : join(realPathOf(parent), basename(path));
    }
}

function lentFolders(workspace: string): readonly string[] {
    const file = join(airlockStateDirectory(), `${airlockInstanceName(workspace)}.lends.json`);
    try {
        return (JSON.parse(readFileSync(file, "utf8")) as { host_path: string }[]).map((lend) => lend.host_path);
    } catch {
        return [];
    }
}

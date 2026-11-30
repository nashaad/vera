import { existsSync } from "node:fs";
import { defaultHostSocketPath } from "../src/host/lockfile.ts";
import { windowsPipeOccupied } from "../src/host/windows-pipe.ts";

export async function desktopFactorySocket(
    home: string,
    platform: NodeJS.Platform = process.platform,
    socketPath: (home: string, platform: NodeJS.Platform) => string = defaultHostSocketPath,
    occupied: (path: string) => Promise<boolean> = windowsPipeOccupied,
    exists: (path: string) => boolean = existsSync,
): Promise<string | undefined> {
    const path = socketPath(home, platform);
    if (platform === "win32") return await occupied(path) ? path : undefined;
    return exists(path) ? path : undefined;
}

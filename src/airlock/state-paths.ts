// Where one workspace's Airlock state lives under the Vera home.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { veraHomeDirectory } from "../profile-paths.ts";

export function airlockStateDirectory(): string {
    return join(veraHomeDirectory(), "airlock");
}

export function airlockInstanceName(workspace: string): string {
    return `airlock-${createHash("sha256").update(workspace).digest("hex").slice(0, 10)}`;
}

/** Whether `vera install airlock` has run in this home. */
export function airlockInstalledIn(home: string): boolean {
    return existsSync(join(home, "airlock", "install.json"));
}

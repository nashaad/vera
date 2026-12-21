// Names used by releases up to 0.1.0-alpha.4, when the page server was called the annex.
// Applies to those releases only; this whole file can go once they are no longer supported.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { pageServerPortPath } from "../host/page-server-port.ts";

// The wrapper file, and the name its process runs under.
export const OLD_PAGE_SERVER_WRAPPER = "vera-annex";
export const OLD_PAGE_SERVER_ROLE = "annex";
export const OLD_PAGE_SERVER_ENTRY = join("src", "annex", "main.ts");
// Relative to the release's bundle folder.
export const OLD_PAGE_SERVER_BUNDLE_ENTRY = "src/annex/main.js";
const OLD_LIVE_KIND = "annex";
const OLD_PORT_FILE = "annex.json";
const OLD_COMMAND = /(?:^|\s)(?:\S*\/)?(?:src\/annex\/main\.ts|bundle\/src\/annex\/main\.js|vera-annex(?:\.exe|\.cmd)?)(?:\s|$)/i;

const STAND_IN_ENTRY = [
    'import { runPageServerEntrypoint } from "../page-server/main.ts";',
    "",
    "await runPageServerEntrypoint();",
    "",
].join("\n");

export function isOldPageServerCommand(command: string): boolean {
    return OLD_COMMAND.test(command);
}

export function liveKindFromStored(kind: string): string {
    return kind === OLD_LIVE_KIND ? "page_server" : kind;
}

export function renameOldPagePortFile(veraHome: string): void {
    const current = pageServerPortPath(veraHome);
    const old = join(dirname(current), OLD_PORT_FILE);
    if (existsSync(current) || !existsSync(old)) return;
    try {
        renameSync(old, current);
    } catch {
        // The next start chooses the port again.
    }
}

export function writeOldEntryStandIn(releaseRoot: string): void {
    const path = join(releaseRoot, OLD_PAGE_SERVER_ENTRY);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, STAND_IN_ENTRY, "utf8");
}

export function writeOldWrapperAlias(releaseRoot: string, currentWrapper: string): void {
    const from = join(releaseRoot, currentWrapper);
    const to = join(releaseRoot, OLD_PAGE_SERVER_WRAPPER);
    writeFileSync(to, readFileSync(from));
    chmodSync(to, statSync(from).mode & 0o777);
}

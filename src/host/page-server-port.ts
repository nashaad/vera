import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// "VERA" on a phone keypad. Only the default Vera home asks for it.
export const DEFAULT_PAGE_SERVER_PORT = 8372;

export interface WantedPageServerPort {
    // undefined means any free port will do.
    readonly port: number | undefined;
    readonly saved: boolean;
}

export function pageServerPortPath(veraHome: string): string {
    return join(veraHome, "runtime", "page-server.json");
}

// Any other home never asks for 8372, even with it saved, so it cannot keep
// the default home off its port.
export function wantedPageServerPort(veraHome: string, defaultHome: string): WantedPageServerPort {
    const isDefaultHome = resolve(veraHome) === resolve(defaultHome);
    const saved = readSavedPageServerPort(veraHome);
    if (saved !== undefined && (isDefaultHome || saved !== DEFAULT_PAGE_SERVER_PORT)) {
        return { port: saved, saved: true };
    }
    return {
        port: isDefaultHome ? DEFAULT_PAGE_SERVER_PORT : undefined,
        saved: false,
    };
}

export function readSavedPageServerPort(veraHome: string): number | undefined {
    let text: string;
    try {
        text = readFileSync(pageServerPortPath(veraHome), "utf8");
    } catch {
        return undefined;
    }
    try {
        const port: unknown = (JSON.parse(text) as { port?: unknown }).port;
        return isListenPort(port) ? port : undefined;
    } catch {
        return undefined;
    }
}

export function savePageServerPort(veraHome: string, port: number): void {
    const path = pageServerPortPath(veraHome);
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ port }, null, 2)}\n`);
    renameSync(temporary, path);
}

function isListenPort(value: unknown): value is number {
    return typeof value === "number"
        && Number.isInteger(value)
        && value > 0
        && value < 65_536;
}

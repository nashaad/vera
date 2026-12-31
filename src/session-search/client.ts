import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import { parseSearchResults } from "../host/session-search-client.ts";
import { isCompiledRelease, runtimePath } from "../release/runtime-path.ts";
import {
    MAX_HITS_IN_ONE_SESSION,
    MAX_HITS_PER_SESSION,
    type LocatedSessionSearchQuery,
    type SessionSearchResults,
} from "../store/session-search.ts";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";

const CHILD_ENTRY = runtimePath(fileURLToPath(new URL("./child.ts", import.meta.url)), "bundle/src/session-search/child.js");
const SEARCH_TIMEOUT_MS = 60_000;

export type SearchSessions = (query: LocatedSessionSearchQuery) => Promise<SessionSearchResults>;

/**
 * Searches in a process of its own, one per query. A new query kills the one
 * still running, whose promise then rejects.
 */
export function sessionSearchProcesses(timeoutMs = SEARCH_TIMEOUT_MS): SearchSessions {
    let running: ChildProcess | undefined;
    return (query) => new Promise((resolve, reject) => {
        running?.kill();
        const child = spawn(process.execPath, [isCompiledRelease() ? "--vera-role=session-search" : CHILD_ENTRY], {
            argv0: "vera-session-search",
            stdio: ["pipe", "pipe", "ignore"],
            timeout: timeoutMs,
            ...backgroundWindowsSpawnOptions(),
        });
        running = child;
        const output: Buffer[] = [];
        const fail = (): void => reject(new Error("The search did not finish."));
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
        child.stdin.on("error", () => {});
        child.once("error", fail);
        child.once("close", (code) => {
            const results = code === 0 ? readResults(Buffer.concat(output).toString("utf8"), query) : undefined;
            if (results === undefined) fail();
            else resolve(results);
        });
        child.stdin.write(`${JSON.stringify({ type: "run", task: query })}\n`);
    });
}

function readResults(output: string, query: LocatedSessionSearchQuery): SessionSearchResults | undefined {
    const maxHits = query.session_id === undefined ? MAX_HITS_PER_SESSION : MAX_HITS_IN_ONE_SESSION;
    try {
        return parseSearchResults((JSON.parse(output) as { reply?: unknown }).reply, maxHits, query.session_id);
    } catch {
        return undefined;
    }
}

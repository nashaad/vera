/**
 * Answers one session search, then the process exits. The parent writes one
 * {"type":"run","task":query} line on stdin and reads one
 * {"type":"result","reply":results} line from stdout. It holds stdin open:
 * end-of-file or a second line stops the search.
 */
import { createInterface } from "node:readline";

import { veraSessionDirectoryIn, selectedVeraHome } from "../profile-paths.ts";
import { searchSessions, type LocatedSessionSearchQuery } from "../store/session-search.ts";

// Resolves with the exit code. The caller exits with it, which also ends a scan still running.
export function serveSessionSearch(): Promise<number> {
    return new Promise((resolve) => {
        const input = createInterface({ input: process.stdin });
        input.once("line", (line) => {
            input.once("line", () => resolve(1));
            void answer(line).then(resolve);
        });
        input.once("close", () => resolve(1));
    });
}

async function answer(line: string): Promise<number> {
    try {
        const { task } = JSON.parse(line) as { task: LocatedSessionSearchQuery };
        const reply = await searchSessions(
            veraSessionDirectoryIn(selectedVeraHome()),
            task,
            task.session_path === undefined ? {} : { sessionPath: task.session_path },
        );
        await new Promise((written) => process.stdout.write(`${JSON.stringify({ type: "result", reply })}\n`, written));
        return 0;
    } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
    }
}

if (import.meta.main) process.exit(await serveSessionSearch());

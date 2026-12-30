import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { rewriteSessionCwd } from "../src/store/session-cwd.ts";
import {
    FACTORY_HELLO_SESSION_ID,
    FACTORY_SAMPLE_CWD,
    FACTORY_TOOLS_SESSION_ID,
} from "./synthesize-factory-home.ts";

/** Make the trial's sample folder beside its home and point the seeded sessions at it. */
export async function useTrialSampleFolder(home: string): Promise<void> {
    const folder = join(dirname(home), "sample");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const sessionId of [FACTORY_HELLO_SESSION_ID, FACTORY_TOOLS_SESSION_ID]) {
        const path = join(home, "runtime", "sessions", `${sessionId}.jsonl`);
        if (!existsSync(path)) continue;
        try {
            // Only the committed placeholder is replaced, so a session moved elsewhere stays there.
            if (headerCwd(path) === FACTORY_SAMPLE_CWD) await rewriteSessionCwd(path, folder);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`Skipped sample session ${sessionId}: ${reason}`);
        }
    }
}

function headerCwd(path: string): unknown {
    const [header] = readFileSync(path, "utf8").split("\n", 1);
    return (JSON.parse(header!) as { cwd?: unknown }).cwd;
}

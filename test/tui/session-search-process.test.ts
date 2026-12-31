import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { veraSessionDirectoryIn } from "../../src/profile-paths.ts";
import { sessionSearchProcesses } from "../../src/session-search/client.ts";
import { SessionStore } from "../../src/store/session-store.ts";

async function withHome(run: () => Promise<void>): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), "vera-search-process-"));
    const before = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    try {
        mkdirSync(veraSessionDirectoryIn(home), { recursive: true });
        const store = await SessionStore.create(join(veraSessionDirectoryIn(home), "s1.jsonl"), { sessionId: "s1", cwd: home });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "find the pirate crow" }] });
        await run();
    } finally {
        if (before === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = before;
        rmSync(home, { recursive: true, force: true });
    }
}

test("@core a terminal search runs in its own process and searches this home", async () => {
    await withHome(async () => {
        const search = sessionSearchProcesses();
        const found = await search({ query: "crow", session_id: "s1" });
        expect(found.results.map((result) => result.session_id)).toEqual(["s1"]);
    });
});

test("@core a newer terminal search stops the one still running", async () => {
    await withHome(async () => {
        const search = sessionSearchProcesses();
        const first = search({ query: "pirate" });
        const second = search({ query: "crow" });
        await expect(first).rejects.toThrow("The search did not finish.");
        expect((await second).results).toHaveLength(1);
    });
});

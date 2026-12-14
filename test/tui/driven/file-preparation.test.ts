import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTuiResumeScenario } from "../../support/tui-resume-child.ts";
import { startTuiTestSession } from "../../support/tui-harness.ts";

test("file lookup failure retains the draft and allows another submission", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-file-prep-"));
    const path = join(home, "crow.txt");
    writeFileSync(path, "crow");
    const scenario = createTuiResumeScenario({ home });
    let rejectLookup: ((error: Error) => void) | undefined;
    const session = await startTuiTestSession({
        home,
        dependencies: () => ({
            ...scenario.dependencies,
            listSessionPage: () => new Promise((_, reject) => { rejectLookup = reject; }),
        }),
    });
    try {
        await session.waitForVisiblePane("Start a conversation");
        session.sendText(`Read ${path}`);
        session.sendKey("Enter");
        await session.waitForVisiblePane("preparing files");
        rejectLookup!(new Error("host unavailable"));
        const pane = await session.waitForVisiblePane("host unavailable");
        expect(pane).toContain("crow.txt");
        session.sendKey("Enter");
        await session.waitForVisiblePane("preparing files");
        rejectLookup!(new Error("host unavailable again"));
        await session.waitForVisiblePane("host unavailable again");
    } finally {
        await session.close();
    }
}, 15_000);

import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTuiCatalogRefreshDependencies } from "../../support/tui-catalog-refresh-child.ts";
import { startTuiTestSession } from "../../support/tui-harness.ts";
import { createSettingsAnsweringClient } from "../../support/settings-answering-client.ts";

test("opens and closes a local Markdown path in the right pane", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-"));
    const path = join(home, "ship.md");
    writeFileSync(path, "# Harbor notes\n\nThe tide is high.\n");
    const session = await startTuiTestSession({
        home,
        width: 120,
        height: 36,
        dependencies: () => createTuiCatalogRefreshDependencies(),
    });
    try {
        await session.waitForVisiblePane("Start a conversation");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open Markdown file");
        session.sendText(path);
        session.sendKey("Enter");
        await session.waitForVisiblePane("Harbor notes");
        const opened = session.captureVisiblePane();
        expect(opened).toContain("ship.md");
        expect(opened).toContain("The tide is high.");
        session.sendKey("C-x");
        session.sendText("o");
        await session.settle();
        session.sendKey("C-x");
        session.sendText("w");
        await session.settle();
        expect(session.captureVisiblePane()).not.toContain("Harbor notes");
        expect(session.captureVisiblePane()).not.toContain("ship.md");
    } finally {
        await session.close();
    }
}, 15_000);

test("offers a Markdown file mentioned in the conversation", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-ref-"));
    const path = join(home, "reference.md");
    writeFileSync(path, "# Referenced harbor\n");
    const session = await startTuiTestSession({
        home,
        width: 120,
        height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({
                agentId: "right-pane-test",
                workspace: home,
                model: "one/model",
                mode: "auto",
                initialUpdates: [{
                    type: "history",
                    entries: [{ kind: "user", text: `Read ${path}` }],
                    seq: 0,
                }],
            }),
        }),
    });
    try {
        await session.waitForVisiblePane("reference.md");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Files mentioned in this conversation");
        const frame = session.captureVisiblePane();
        expect(frame).toContain("Enter a path");
        expect(frame).toContain("reference.md");
        session.sendKey("Down");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Referenced harbor");
    } finally {
        await session.close();
    }
}, 15_000);

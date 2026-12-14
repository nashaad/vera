import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createTuiCatalogRefreshDependencies } from "../../support/tui-catalog-refresh-child.ts";
import { startTuiTestSession, waitForAnswerKeys } from "../../support/tui-harness.ts";
import { createSettingsAnsweringClient } from "../../support/settings-answering-client.ts";
import { AsyncQueue } from "../../../src/engine/async-queue.ts";
import type { AgentUpdate, ClientCommand } from "../../../src/engine/protocol.ts";
import { createHomeClient } from "../../../clients/tui/home-client.ts";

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
        await session.waitForVisiblePane("Open in sidebar");
        session.sendKey("Down");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Open local file");
        session.sendText(path);
        session.sendKey("Enter");
        await session.waitForVisiblePane("Harbor notes");
        const opened = session.captureVisiblePane();
        expect(opened).toContain("ship.md");
        expect(opened).toContain("The tide is high.");
        session.sendKey("Escape");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendKey("Escape");
        await session.waitForVisiblePane("The tide is high.");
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

test("the welcome picker explains BTW eligibility without a dead action", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-welcome-"));
    const session = await startTuiTestSession({ home, width: 100, height: 36, dependencies: () => createTuiCatalogRefreshDependencies() });
    try {
        await session.waitForVisiblePane("Start a conversation");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("You can start a BTW after your first");
        expect(session.captureVisiblePane()).toContain("message in the main chat.");
        expect(session.captureVisiblePane()).not.toContain("New BTW");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Open local file");
    } finally {
        await session.close();
    }
}, 15_000);

test("welcome sidebar controls remain clickable over an open file", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-welcome-click-"));
    const path = join(home, "map.md");
    writeFileSync(path, "# Crow's map\n\nA reef lies ahead.\n");
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({ client: createHomeClient(home), listAgents: async () => [] }),
    });
    try {
        await session.waitForVisiblePane("New conversation");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendText("p");
        await session.waitForVisiblePane("Open local file");
        session.sendText(path);
        session.sendKey("Enter");
        await session.waitForVisiblePane("A reef lies ahead.");
        const lines = session.captureVisiblePane().split("\n");
        const row = lines.findIndex((line) => line.includes("Back") && line.includes("+"));
        expect(row).toBeGreaterThanOrEqual(0);
        await session.sendMouseClick(lines[row]!.lastIndexOf("+") - 1, row);
        await session.waitForVisiblePane("Open in sidebar");
        await session.sendMouseClick(lines[row]!.lastIndexOf("›"), row);
        await session.settle();
        expect(session.captureVisiblePane()).toContain("New conversation");
        expect(session.captureVisiblePane()).not.toContain("Open in sidebar");
        expect(session.captureVisiblePane()).not.toContain("← Back");
    } finally {
        await session.close();
    }
}, 15_000);

test("offers a Markdown file mentioned in the conversation", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-ref-"));
    const path = join(home, "reference.md");
    writeFileSync(path, "# Referenced harbor\n\n" + "Dock inventory\n\n".repeat(80));
    mkdirSync(join(home, ".local"));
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
                    entries: [{ kind: "user", text: `Read ${path} in 2.7s under ${home}/.local` }],
                    seq: 0,
                }],
            }),
        }),
    });
    try {
        await session.waitForVisiblePane("reference.md");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        const frame = session.captureVisiblePane();
        expect(frame).toContain("Files  1");
        const hints = frame.split("\n").find((line) => line.includes("enter open"));
        expect(hints).toContain("esc back");
        expect(hints).not.toContain("Ctrl+P");
        const divider = hints!.indexOf("│");
        expect(divider).toBeGreaterThan(0);
        expect(frame.split("\n").some((line) => line.slice(divider).includes("Ctrl+P commands"))).toBe(false);
        expect(frame).toContain("Enter a path");
        expect(frame).toContain("reference.md");
        const lines = frame.split("\n");
        const row = lines.findIndex((line) => line.lastIndexOf("reference.md") >= 76);
        expect(row).toBeGreaterThanOrEqual(0);
        await session.sendMouseClick(lines[row]!.lastIndexOf("reference.md"), row);
        await session.waitForVisiblePane("Referenced harbor");
    } finally {
        await session.close();
    }
}, 15_000);

test("opens and focuses a new BTW chat while a document is open", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-chat-"));
    const path = join(home, "reference.md");
    writeFileSync(path, "# Harbor reference\n");
    const received: string[] = [];
    const session = await startTuiTestSession({
        home,
        width: 120,
        height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({
                agentId: "primary", workspace: home, model: "one/model", mode: "auto",
                supportsHostCapability: () => true,
                initialUpdates: [{ type: "history", entries: [{ kind: "user", text: `Read ${path}` }], seq: 0 }],
            }),
            branchAgent: async () => createSettingsAnsweringClient({
                agentId: "side-chat", workspace: home, model: "one/model", mode: "auto",
                onCommand(command) { if (command.type === "prompt") received.push(command.content); },
            }),
            attachAgent: async () => createSettingsAnsweringClient({ agentId: "side-chat", workspace: home, model: "one/model", mode: "auto" }),
            syncAgentContext: async () => ({ outcome: "unchanged", turns: 0 }),
        }),
    });
    try {
        await session.waitForVisiblePane("reference.md");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendKey("Down");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Harbor reference");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Message sidekick");
        expect(session.captureVisiblePane()).toContain("BTW");
        session.sendText("Question for the side chat");
        session.sendKey("Enter");
        await session.settle();
        expect(received).toEqual(["Question for the side chat"]);
        expect(session.captureVisiblePane()).toContain("reference.md");
        session.sendKey("C-\\");
        await session.settle();
        const full = session.captureVisiblePane();
        expect(full).toContain("Message sidekick");
        expect(full).not.toContain("Ctrl+P commands");
        expect(full.split("\n").some((line) => line.includes("ready") && line.includes("[DEV"))).toBe(false);
    } finally {
        await session.close();
    }
}, 15_000);

test("a refused BTW end remains open and reports a retry", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-refused-"));
    const requests: string[] = [];
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({ agentId: "primary", workspace: home, model: "one/model", mode: "auto", supportsHostCapability: () => true }),
            branchAgent: async () => createSettingsAnsweringClient({ agentId: "side-chat", workspace: home, model: "one/model", mode: "auto" }),
            attachAgent: async () => createSettingsAnsweringClient({ agentId: "side-chat", workspace: home, model: "one/model", mode: "auto" }),
            syncAgentContext: async () => ({ outcome: "unchanged", turns: 0 }),
            closeSession: async (id: string) => { requests.push(id); return { status: "rejected", reason: "failed" } as const; },
        }),
    });
    try {
        await session.waitForVisiblePane("Message Vera");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("New BTW");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Message sidekick");
        session.sendKey("C-\\");
        await session.settle();
        session.sendKey("C-x");
        session.sendText("w");
        await session.waitForVisiblePane("End this BTW chat?");
        session.sendKey("Enter");
        await session.settle();
        expect(requests).toEqual([]);
        session.sendKey("C-x");
        session.sendText("w");
        await session.waitForVisiblePane("End this BTW chat?");
        session.sendKey("Down");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Could not end BTW chat");
        expect(session.captureVisiblePane()).toContain("Try again");
        expect(requests).toEqual(["side-chat"]);
        session.sendKey("Enter");
        await session.waitForVisiblePane("Message sidekick");
        expect(session.captureVisiblePane()).toContain("BTW");
    } finally {
        await session.close();
    }
}, 15_000);

test("opens a related conversation from the sidebar picker", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-existing-"));
    const received: string[] = [];
    const session = await startTuiTestSession({
        home,
        width: 120,
        height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({ agentId: "primary", workspace: home, model: "one/model", mode: "auto" }),
            listSessionPage: async () => ({ agents: [{
                id: "existing-side", title: "Harbor chat", workspace: home, session_path: `${home}/side.jsonl`,
                kind: "interactive", status: "idle", live: true, forked_from: "primary",
            }] }),
            attachAgent: async () => createSettingsAnsweringClient({
                agentId: "existing-side", workspace: home, model: "one/model", mode: "auto",
                onCommand(command) { if (command.type === "prompt") received.push(command.content); },
            }),
        }),
    });
    try {
        await session.waitForVisiblePane("one/model");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Harbor chat");
        session.sendKey("Down");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Ask a follow-up question");
        await session.settle();
        session.sendText("Follow up");
        session.sendKey("Enter");
        await session.settle();
        expect(received).toEqual(["Follow up"]);
    } finally {
        await session.close();
    }
}, 15_000);

test("closing the sidebar picker returns to the open document", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-dismiss-"));
    const path = join(home, "reference.md");
    writeFileSync(path, "# Harbor reference\n");
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({
                agentId: "primary", workspace: home, model: "one/model", mode: "auto",
                initialUpdates: [{ type: "history", entries: [{ kind: "user", text: `Read ${path}` }], seq: 0 }],
            }),
        }),
    });
    try {
        await session.waitForVisiblePane("reference.md");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendKey("Down");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Harbor reference");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.resize(100, 28);
        await session.settle();
        expect(session.captureVisiblePane()).toContain("Open in sidebar");
        session.sendKey("Escape");
        await session.waitForVisiblePane("Harbor reference");
        expect(session.captureVisiblePane()).not.toContain("Open in sidebar");
    } finally {
        await session.close();
    }
}, 15_000);

test("a narrow terminal can still use the picker", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-narrow-"));
    const session = await startTuiTestSession({
        home, width: 48, height: 30,
        dependencies: () => ({
            client: createSettingsAnsweringClient({ agentId: "primary", workspace: home, model: "one/model", mode: "auto" }),
        }),
    });
    try {
        await session.waitForVisiblePane("one/model");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        expect(session.captureVisiblePane()).toContain("New BTW");
        session.sendKey("Escape");
        await session.settle();
        expect(session.captureVisiblePane()).not.toContain("Open in sidebar");
    } finally {
        await session.close();
    }
}, 15_000);

test("the TUI can close while the sidebar picker is open", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-close-"));
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({ agentId: "primary", workspace: home, model: "one/model", mode: "auto" }),
        }),
    });
    try {
        await session.waitForVisiblePane("one/model");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
    } finally {
        await session.close();
    }
}, 15_000);

test("a pending approval takes precedence over the sidebar picker", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-approval-"));
    const updates = new AsyncQueue<AgentUpdate>();
    updates.push({ type: "history", entries: [], seq: 0 });
    const sent: ClientCommand[] = [];
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({
            client: {
                agentId: "primary", workspace: home,
                async send(command) { sent.push(command); },
                receive(signal) { return updates.receive(signal); },
                async detach() {}, close() {},
            },
        }),
    });
    try {
        await session.waitForVisiblePane("Message Vera");
        session.sendKey("C-x"); session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        updates.push({
            type: "ui_request", requestId: "approval", seq: 1,
            request: { type: "tool_approval", toolCall: { id: "call", name: "bash", input: { command: "ls" } }, reason: "Confirm the command", warning: "" },
        });
        await session.waitForVisiblePane("Confirm the command");
        await waitForAnswerKeys(session);
        session.sendKey("1");
        await session.settle();
        expect(sent.some((command) => command.type === "ui_response" && command.requestId === "approval")).toBe(true);
        expect(session.captureVisiblePane()).not.toContain("Open in sidebar");
    } finally {
        await session.close();
    }
}, 15_000);

test("btw opens and focuses a side chat over an open document", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-btw-"));
    const path = join(home, "reference.md");
    writeFileSync(path, "# Harbor reference\n");
    const received: string[] = [];
    const branched = Promise.withResolvers<void>();
    let branchCount = 0;
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({
                agentId: "primary", workspace: home, model: "one/model", mode: "auto",
                supportsHostCapability: () => true,
                initialUpdates: [{ type: "history", entries: [{ kind: "user", text: `Read ${path}` }], seq: 0 }],
            }),
            branchAgent: async () => {
                branchCount++;
                branched.resolve();
                return createSettingsAnsweringClient({
                    agentId: "sidekick", workspace: home, model: "one/model", mode: "auto",
                    onCommand(command) { if (command.type === "prompt") received.push(command.content); },
                });
            },
            syncAgentContext: async () => ({ outcome: "unchanged", turns: 0 }),
        }),
    });
    try {
        await session.waitForVisiblePane("reference.md");
        session.sendKey("C-x");
        session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendKey("Down");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Harbor reference");
        session.sendText("/btw");
        await session.waitForVisiblePane("readonly sidekick");
        session.sendKey("Enter");
        await Promise.race([branched.promise, Bun.sleep(1000).then(() => { throw new Error(session.captureVisiblePane()); })]);
        await session.settle();
        session.sendText("A side question");
        session.sendKey("Enter");
        await session.settle();
        expect(received).toEqual(["A side question"]);
        expect(branchCount).toBe(1);
        expect(session.captureVisiblePane()).toContain("reference.md");
    } finally {
        await session.close();
    }
}, 15_000);

test("btw reopens the restored side chat when a document is selected", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-restore-btw-"));
    const path = join(home, "reference.md");
    writeFileSync(path, "# Harbor reference\n");
    let branches = 0;
    let attaches = 0;
    const branchReady = Promise.withResolvers<void>();
    const attached = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<string>();
    const dependencies = () => ({
        client: createSettingsAnsweringClient({
            agentId: "primary", workspace: home, model: "one/model", mode: "auto",
            supportsHostCapability: () => true,
            initialUpdates: [{ type: "history" as const, entries: [{ kind: "user" as const, text: `Read ${path}` }], seq: 0 }],
        }),
        branchAgent: async () => {
            branches++;
            branchReady.resolve();
            return createSettingsAnsweringClient({ agentId: "sidekick", workspace: home, model: "one/model", mode: "auto" });
        },
        attachAgent: async () => {
            attaches++;
            attached.resolve();
            return createSettingsAnsweringClient({
                agentId: "sidekick", workspace: home, model: "one/model", mode: "auto",
                onCommand(command) { if (command.type === "prompt") delivered.resolve(command.content); },
            });
        },
        syncAgentContext: async () => ({ outcome: "unchanged" as const, turns: 0 }),
    });
    const first = await startTuiTestSession({ home, width: 120, height: 36, dependencies });
    try {
        await first.waitForVisiblePane("reference.md");
        first.sendKey("C-x"); first.sendText("f");
        await first.waitForVisiblePane("Open in sidebar");
        first.sendKey("Down"); first.sendKey("Enter");
        await first.waitForVisiblePane("Harbor reference");
        first.sendText("/btw");
        await first.waitForVisiblePane("readonly sidekick");
        first.sendKey("Enter");
        await Promise.race([branchReady.promise, Bun.sleep(1000).then(() => { throw new Error(first.captureVisiblePane()); })]);
        await first.settle();
        first.sendKey("C-x"); first.sendText("p");
        await first.waitForVisiblePane("Harbor reference");
    } finally {
        await first.close();
    }
    const second = await startTuiTestSession({ home, width: 120, height: 36, dependencies });
    try {
        await second.waitForVisiblePane("Harbor reference");
        await Promise.race([attached.promise, Bun.sleep(1000).then(() => { throw new Error(second.captureVisiblePane()); })]);
        await second.settle();
        second.sendText("/btw");
        await second.waitForVisiblePane("readonly sidekick");
        second.sendKey("Enter");
        await second.settle();
        second.sendText("Restored question");
        second.sendKey("Enter");
        expect(await Promise.race([delivered.promise, Bun.sleep(1000).then(() => "not delivered")])).toBe("Restored question");
        expect(branches).toBe(1);
        expect(attaches).toBeGreaterThanOrEqual(2);
        expect(second.captureVisiblePane()).toContain("reference.md");
        expect(second.captureVisiblePane()).toContain("BTW");
    } finally {
        await second.close();
    }
}, 15_000);

test("an image tab remains visible after resizing the terminal", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-image-resize-"));
    const path = join(home, "reference.png");
    await sharp({ create: { width: 300, height: 160, channels: 4, background: "#ff8800" } }).png().toFile(path);
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({
                agentId: "primary", workspace: home, model: "one/model", mode: "auto",
                initialUpdates: [{ type: "history", entries: [{ kind: "user", text: `Read ${path}` }], seq: 0 }],
            }),
        }),
    });
    try {
        await session.waitForVisiblePane("reference.png");
        session.sendKey("C-x"); session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendKey("Down"); session.sendKey("Enter");
        await session.waitForVisiblePaneWhere((frame) => /[\u2580-\u259f]/u.test(frame), "image cells");
        session.resize(90, 30);
        await session.settle(400);
        const frame = session.captureVisiblePane();
        expect(frame).toContain("reference.png");
        expect(frame).toMatch(/[\u2580-\u259f]/u);
    } finally {
        await session.close();
    }
}, 15_000);

test("opens an image from a manually entered path", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-right-pane-image-path-"));
    const path = join(home, "sketch.png");
    await sharp({ create: { width: 40, height: 20, channels: 4, background: "#ff8800" } }).png().toFile(path);
    const session = await startTuiTestSession({
        home, width: 120, height: 36,
        dependencies: () => ({
            client: createSettingsAnsweringClient({ agentId: "primary", workspace: home, model: "one/model", mode: "auto" }),
        }),
    });
    try {
        await session.waitForVisiblePane("one/model");
        session.sendKey("C-x"); session.sendText("f");
        await session.waitForVisiblePane("Open in sidebar");
        session.sendText("p");
        await session.waitForVisiblePane("Open local file");
        session.sendText(path); session.sendKey("Enter");
        await session.waitForVisiblePane("sketch.png");
        await session.waitForVisiblePaneWhere((frame) => /[\u2580-\u259f]/u.test(frame), "image cells");
    } finally {
        await session.close();
    }
}, 15_000);

import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp from "sharp";

import type { TuiAgentClient } from "../../../clients/tui/main.ts";
import { AsyncQueue } from "../../../src/engine/async-queue.ts";
import type { AgentUpdate, ClientCommand } from "../../../src/engine/protocol.ts";
import { HOST_CAPABILITY_AGENT_IMAGE_READ } from "../../../src/host/capabilities.ts";
import { createSettingsAnsweringClient } from "../../support/settings-answering-client.ts";
import { startTuiTestSession, waitForAnswerKeys } from "../../support/tui-harness.ts";

async function png(red: number, green: number): Promise<Buffer> {
    return sharp({ create: { width: 320, height: 160, channels: 3, background: { r: red, g: green, b: 40 } } })
        .png()
        .toBuffer();
}

function createImageClient(bytes: Buffer, capable: boolean) {
    const updates = new AsyncQueue<AgentUpdate>();
    const commands: ClientCommand[] = [];
    const reads: string[] = [];
    updates.push({
        type: "history",
        entries: [{
            kind: "user",
            text: "look at these",
            attachments: [{ id: "one", name: "first.png" }, { id: "two", name: "second.png" }],
        }],
        seq: 0,
    });
    const client: TuiAgentClient = {
        async send(command) {
            commands.push(command);
            if (command.type === "attach_image") {
                updates.push({
                    type: "image_attached",
                    requestId: command.requestId,
                    attachment: { id: "three", name: "third.png" },
                } as AgentUpdate);
            }
        },
        receive: (signal) => updates.receive(signal),
        supportsHostCapability: (capability) => capable && capability === HOST_CAPABILITY_AGENT_IMAGE_READ,
        async readImageAttachment(id) {
            reads.push(id);
            return { mediaType: "image/png", dataBase64: bytes.toString("base64") };
        },
        async detach() {},
        close() {},
    };
    return { client, commands, reads, push: (update: AgentUpdate) => updates.push(update) };
}

const BLOCKS = /[▀▄█▌▐▖▗▘▝▞▚▙▛▜▟]/;

/** Rows below the sent message's labels that hold picture cells. */
function thumbnailPosition(pane: string): { x: number; y: number } {
    const lines = pane.split("\n");
    const label = lines.findIndex((line) => line.includes("Image second.png"));
    const offset = lines.slice(label + 1).findIndex((line) => BLOCKS.test(line));
    const y = label + 1 + offset;
    return { x: lines[y]!.search(BLOCKS), y };
}

async function start(capable: boolean) {
    const home = mkdtempSync(join(tmpdir(), "vera-tui-thumbnails-"));
    const bytes = await png(220, 40);
    const fake = createImageClient(bytes, capable);
    const session = await startTuiTestSession({
        home,
        width: 100,
        height: 40,
        dependencies: () => ({ client: fake.client }),
    });
    await session.waitForVisiblePane("Image second.png");
    return { home, bytes, fake, session };
}

test("@core keys in the large image view never reach the session", async () => {
    const { fake, session } = await start(true);
    try {
        await session.settle(500);
        session.sendText("abc");
        await session.waitForVisiblePane("abc");
        session.sendKey("Enter");
        await session.waitForVisiblePane("Image second.png");
        session.sendText("draft");
        await session.waitForVisiblePane("draft");
        await session.settle(300);

        const { x, y } = thumbnailPosition(session.captureVisiblePane());
        await session.sendMouseClick(x, y);
        await session.waitForVisiblePane("Image 1 of 2");
        const sent = fake.commands.length;

        session.sendKey("Right");
        await session.waitForVisiblePane("Image 2 of 2");
        session.sendKey("Left");
        await session.waitForVisiblePane("Image 1 of 2");
        session.sendKey("Left");
        session.sendKey("Escape");
        await session.waitForVisiblePaneWhere((pane) => !pane.includes("Image 1 of 2"), "viewer closed");
        await session.settle(300);
        expect(fake.commands.length).toBe(sent);

        // The composer cursor did not move, and Escape is the session's again.
        session.sendText("X");
        await session.waitForVisiblePane("draftX");
        session.sendKey("Escape");
        await session.settle(300);
        expect(fake.commands.slice(sent).map((command) => command.type)).toContain("abort");
    } finally {
        await session.close();
    }
}, 30_000);

test("@core a request behind the large view waits, and Escape and paste stay in the view", async () => {
    const { fake, session } = await start(true);
    try {
        await session.settle(500);
        const { x, y } = thumbnailPosition(session.captureVisiblePane());
        await session.sendMouseClick(x, y);
        await session.waitForVisiblePane("Image 1 of 2");

        fake.push({
            type: "ui_request", requestId: "approval", seq: 1,
            request: { type: "tool_approval", toolCall: { id: "call", name: "bash", input: { command: "ls" } }, reason: "Confirm the command", warning: "" },
        } as AgentUpdate);
        await waitForAnswerKeys(session);
        expect(session.captureVisiblePane()).toContain("Image 1 of 2");
        expect(session.captureVisiblePane()).not.toContain("Confirm the command");
        const sent = fake.commands.length;

        session.sendKey("1");
        await session.sendPaste("pasted words");
        session.sendKey("Escape");
        await session.settle(200);
        session.sendKey("Escape");
        await session.waitForVisiblePane("Confirm the command");
        await session.settle(300);
        expect(session.captureVisiblePane()).not.toContain("Image 1 of 2");
        expect(session.captureVisiblePane()).not.toContain("pasted words");
        expect(fake.commands.length).toBe(sent);

        await waitForAnswerKeys(session);
        session.sendKey("1");
        await session.settle(300);
        expect(fake.commands.slice(sent).map((command) => command.type)).toContain("ui_response");
    } finally {
        await session.close();
    }
}, 30_000);

test("a pending image shows a thumbnail that goes with its chip", async () => {
    const { home, bytes, fake, session } = await start(true);
    try {
        await session.settle(500);
        const rows = () => session.captureVisiblePane().split("\n").filter((line) => BLOCKS.test(line)).length;
        const before = rows();
        const path = join(home, "third.png");
        writeFileSync(path, bytes);
        await session.sendPaste(path);
        await session.waitForVisiblePane("[Image 1]");
        await session.settle(500);
        expect(fake.reads).toContain("three");
        expect(rows()).toBeGreaterThanOrEqual(before + 4);

        session.sendKey("BSpace");
        session.sendKey("BSpace");
        await session.waitForVisiblePaneWhere((pane) => !pane.includes("[Image 1]"), "chip removed");
        await session.settle(300);
        expect(rows()).toBe(before);
    } finally {
        await session.close();
    }
}, 30_000);

test("without the host capability only the labels show", async () => {
    const { fake, session } = await start(false);
    try {
        await session.settle(500);
        const pane = session.captureVisiblePane();
        expect(pane).toContain("Image first.png");
        expect(fake.reads).toEqual([]);
    } finally {
        await session.close();
    }
}, 30_000);

test("a side chat shows pictures and reads them through its own client", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-tui-thumbnails-side-"));
    const bytes = await png(220, 40);
    const image = join(home, "shot.png");
    writeFileSync(image, bytes);
    const reads: string[] = [];
    const side = createSettingsAnsweringClient({
        agentId: "sidekick",
        workspace: home,
        model: "one/model",
        mode: "auto",
        initialUpdates: [{
            type: "history",
            entries: [{ kind: "user", text: "side sent", attachments: [{ id: "sent", name: "sent.png" }] }],
            seq: 0,
        }],
        onCommand(command, push) {
            if (command.type !== "attach_image") return;
            push({
                type: "image_attached",
                requestId: command.requestId,
                attachment: { id: "pending", name: "shot.png" },
            } as AgentUpdate);
        },
    });
    const session = await startTuiTestSession({
        home,
        width: 140,
        height: 40,
        dependencies: () => ({
            client: createSettingsAnsweringClient({
                agentId: "primary",
                workspace: home,
                model: "one/model",
                mode: "auto",
                supportsHostCapability: () => true,
                initialUpdates: [{ type: "history", entries: [{ kind: "user", text: "main question" }], seq: 0 }],
            }),
            branchAgent: async () => Object.assign(side, {
                supportsHostCapability: () => true,
                async readImageAttachment(id: string) {
                    reads.push(id);
                    return { mediaType: "image/png", dataBase64: bytes.toString("base64") };
                },
            }),
            syncAgentContext: async () => ({ outcome: "unchanged" as const, turns: 0 }),
        }),
    });
    try {
        await session.waitForVisiblePane("main question");
        session.sendText("/btw");
        await session.waitForVisiblePane("readonly sidekick");
        session.sendKey("Enter");
        await session.waitForVisiblePaneWhere((frame) => BLOCKS.test(frame), "sent picture");
        await session.sendPaste(image);
        await session.waitForVisiblePaneWhere(() => reads.includes("pending"), "pending picture read");
        expect(reads).toEqual(["sent", "pending"]);
    } finally {
        await session.close();
    }
}, 20_000);

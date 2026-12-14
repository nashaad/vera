import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { waitForAnswerKeys } from "../support/tui-harness.ts";
import { journeyHome, scriptedModel, textReply, toolReply } from "./support/conversation-fixtures.ts";
import { createLockedJourney } from "./support/locked-journey.ts";

const MARKER = "The crow found the map.\n";
const REPLY = "The crow awaits orders.";

async function approvalJourney(decision: "yes" | "no"): Promise<void> {
    const model = scriptedModel([
        toolReply({
            type: "tool_call",
            id: "crow-map",
            name: "write",
            input: { path: "../crow-map.txt", content: MARKER },
        }),
        textReply(REPLY),
    ]);
    const journey = createLockedJourney({ home: journeyHome, adapter: model.adapter });
    const markerPath = join(journey.workspace, "..", "crow-map.txt");
    try {
        const tui = await journey.launch();
        await tui.waitForVisiblePane("V  E  R  A");
        tui.sendText("Write the crow's map.");
        tui.sendKey("Enter");
        const prompt = await tui.waitForVisiblePaneWhere(
            (pane) => /\b\d+ Don't allow\b/.test(pane),
            "the tool approval prompt",
        );
        expect(existsSync(markerPath)).toBe(false);
        const noKey = prompt.match(/\b(\d+) Don't allow\b/)?.[1];
        if (noKey === undefined) throw new Error("Approval prompt has no Don't allow answer");
        await waitForAnswerKeys(tui);
        tui.sendKey(decision === "yes" ? "1" : noKey);
        await tui.waitForVisiblePane(REPLY);

        if (decision === "yes") {
            expect(readFileSync(markerPath, "utf8")).toBe(MARKER);
        } else {
            expect(existsSync(markerPath)).toBe(false);
            const refusal = model.requests[1]?.flatMap((message) =>
                message.role === "tool_result" && message.toolCallId === "crow-map"
                    ? message.content.map((part) => part.text)
                    : []);
            expect(refusal?.join(" ")).toContain("Tool use was denied by the user.");
        }
    } finally {
        await journey.dispose();
    }
}

test("an approved tool call runs", async () => {
    await approvalJourney("yes");
}, 20_000);

test("a refused tool call does not run and the model receives the refusal", async () => {
    await approvalJourney("no");
}, 20_000);

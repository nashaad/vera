import { expect, test } from "bun:test";

import { journeyHome, scriptedModel, textReply } from "./support/conversation-fixtures.ts";
import { createLockedJourney } from "./support/locked-journey.ts";

const FIRST_MESSAGE = "Where is the crow's map?";
const FIRST_REPLY = "The crow has the map aboard.";

test("a new conversation sends its first message, answers, and is listed", async () => {
    const model = scriptedModel([textReply(FIRST_REPLY)]);
    const journey = createLockedJourney({ home: journeyHome, adapter: model.adapter });
    try {
        const tui = await journey.launch();
        await tui.waitForVisiblePane("V  E  R  A");
        tui.sendKey("C-n");
        await tui.waitForVisiblePane("Message Vera");
        tui.sendText(FIRST_MESSAGE);
        tui.sendKey("Enter");
        const conversation = await tui.waitForVisiblePane(FIRST_REPLY);
        expect(conversation).toContain(FIRST_MESSAGE);
        expect(model.requests[0]).toContainEqual({
            role: "user",
            content: [{ type: "text", text: FIRST_MESSAGE }],
        });

        tui.sendKey("C-e");
        const picker = await tui.waitForVisiblePaneWhere(
            (pane) => pane.includes("Resume") && !pane.includes("Loading conversations"),
            "the loaded conversation picker",
        );
        expect(picker).toContain(FIRST_MESSAGE);
    } finally {
        await journey.dispose();
    }
}, 20_000);

import { expect, test } from "bun:test";

import { journeyHome, scriptedModel, textReply } from "./support/conversation-fixtures.ts";
import { createLockedJourney } from "./support/locked-journey.ts";

const FIRST_MESSAGE = "Where is the crow's map?";
const FIRST_REPLY = "The crow has the map aboard.";
const NEXT_MESSAGE = "Where does the crow sail next?";
const NEXT_REPLY = "The crow sails to the island.";

test("a finished conversation resumes after a host restart and continues", async () => {
    const model = scriptedModel([textReply(FIRST_REPLY), textReply(NEXT_REPLY)]);
    const journey = createLockedJourney({ home: journeyHome, adapter: model.adapter });
    try {
        const first = await journey.launch();
        await first.waitForVisiblePane("V  E  R  A");
        first.sendText(FIRST_MESSAGE);
        first.sendKey("Enter");
        await first.waitForVisiblePaneWhere(
            (pane) => pane.includes(FIRST_REPLY) && pane.includes("ready"),
            "the completed first reply",
        );
        await journey.quit();

        const second = await journey.launch();
        await second.waitForVisiblePane("V  E  R  A");
        second.sendKey("C-e");
        await second.waitForVisiblePaneWhere(
            (pane) => pane.includes("Resume") && pane.includes(FIRST_MESSAGE),
            "the saved conversation in Resume",
        );
        second.sendKey("Enter");
        const restored = await second.waitForVisiblePane(FIRST_REPLY);
        expect(restored).toContain(FIRST_MESSAGE);
        second.sendText(NEXT_MESSAGE);
        second.sendKey("Enter");
        const continued = await second.waitForVisiblePane(NEXT_REPLY);
        expect(continued).toContain(NEXT_MESSAGE);

        const messages = model.requests[1] ?? [];
        const previousUser = messages.findIndex((message) =>
            message.role === "user" && message.content.some((part) => part.type === "text" && part.text === FIRST_MESSAGE));
        const previousReply = messages.findIndex((message) =>
            message.role === "assistant" && message.content.some((part) => part.type === "text" && part.text === FIRST_REPLY));
        const nextUser = messages.findIndex((message) =>
            message.role === "user" && message.content.some((part) => part.type === "text" && part.text === NEXT_MESSAGE));
        expect(previousUser).toBeGreaterThanOrEqual(0);
        expect(previousReply).toBeGreaterThan(previousUser);
        expect(nextUser).toBeGreaterThan(previousReply);
    } finally {
        await journey.dispose();
    }
}, 20_000);

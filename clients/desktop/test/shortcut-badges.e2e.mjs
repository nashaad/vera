// Sidebar shortcut badge test for the desktop shell. Run with: node clients/desktop/test/shortcut-badges.e2e.mjs
// Holds the primary modifier, presses a shortcut, and checks the badges stay until the modifier is released.

import { MODIFIER, startTrial } from "./trial.mjs";

const MODIFIER_KEY = MODIFIER === "meta" ? "Meta" : "Control";
// Shortcuts the main process handles, none of which hides the sidebar.
const CHORDS = [
    { name: "right pane", key: "B", extra: ["alt"] },
    { name: "panel", key: "J", extra: [] },
    { name: "new chat", key: "N", extra: [] },
    { name: "settings", key: ",", extra: [] },
    { name: "next", key: "]", extra: [] },
    { name: "back", key: "[", extra: ["shift"] },
];

const trial = startTrial();
let failed = false;
try {
    const app = await trial.launch();
    const page = await app.firstWindow();
    await page.waitForSelector(".composer-input", { timeout: 45_000 });
    await trial.waitForHost();

    const send = (type, keyCode, modifiers) => app.evaluate(({ BrowserWindow }, input) => {
        BrowserWindow.getAllWindows()[0].webContents.sendInputEvent(input);
    }, { type, keyCode, modifiers });
    const expectBadges = async (shown, when) => {
        await page.waitForFunction((expected) => (document.documentElement.dataset.modHeld === "true") === expected, shown, { timeout: 2_000 })
            .catch(() => { throw new Error(`Badges should be ${shown ? "shown" : "hidden"} ${when}.`); });
    };

    for (const chord of CHORDS) {
        await send("keyDown", MODIFIER_KEY, [MODIFIER]);
        await expectBadges(true, `while the modifier is held before ${chord.name}`);
        await send("keyDown", chord.key, [MODIFIER, ...chord.extra]);
        await send("keyUp", chord.key, [MODIFIER, ...chord.extra]);
        // Long enough for badges that a chord wrongly hid to stay hidden.
        await page.waitForTimeout(400);
        await expectBadges(true, `after ${chord.name}`);
        await send("keyUp", MODIFIER_KEY, []);
        await expectBadges(false, `after releasing the modifier following ${chord.name}`);
        console.log(`${chord.name}  passed`);
    }
    console.log("shortcut badges e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    await trial.cleanup();
}
process.exit(failed ? 1 : 0);

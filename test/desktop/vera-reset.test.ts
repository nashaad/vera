import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { RESET_STEPS_DIALOG } from "../../clients/desktop/src/reset.ts";

test("Reset Vera shows the steps and says nothing is deleted", () => {
    expect(RESET_STEPS_DIALOG.message).toBe("Reset Vera");
    expect(RESET_STEPS_DIALOG.detail).toContain("1. Quit Vera.");
    expect(RESET_STEPS_DIALOG.detail).toContain("run: vera reset");
    expect(RESET_STEPS_DIALOG.detail).toContain("chats, settings and logins are moved aside");
    expect(RESET_STEPS_DIALOG.detail).toContain("nothing is deleted");
});

test("Reset Vera starts no process and does not quit the app", () => {
    const source = readFileSync(new URL("../../clients/desktop/src/reset.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/child_process|spawn|app\.(exit|quit)/);
    const main = readFileSync(new URL("../../clients/desktop/src/main.ts", import.meta.url), "utf8");
    const handler = main.slice(main.indexOf("function showResetSteps"), main.indexOf("function sendCommand"));
    expect(handler).not.toMatch(/spawn|app\.(exit|quit)/);
});

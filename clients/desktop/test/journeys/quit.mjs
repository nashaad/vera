import { appendFileSync } from "node:fs";
import { closeApp } from "../trial.mjs";

export async function quitTrial(app, watch, watchFailures, beginQuit, quitLog, sample) {
    watchFailures.push(...await watch.check());
    beginQuit();
    await app.evaluate(({ app: electronApp, BrowserWindow }, logPath) => {
        const fs = process.getBuiltinModule("fs");
        const log = (event) => fs.appendFileSync(logPath, `${new Date().toISOString()} ${event}\n`);
        electronApp.on("before-quit", () => log("before-quit"));
        electronApp.on("will-quit", () => log("will-quit"));
        for (const window of BrowserWindow.getAllWindows()) window.on("closed", () => log("window-closed"));
        process.on("exit", () => log("main-process-exit"));
    }, quitLog);
    appendFileSync(quitLog, `${new Date().toISOString()} quit-request\n`);
    await closeApp(app, { timeoutMs: 60_000 });
    appendFileSync(quitLog, `${new Date().toISOString()} app-close-resolved\n`);
    sample();
}

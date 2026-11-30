import { readFileSync } from "node:fs";
import { join } from "node:path";

export async function armProductRelaunch(app, root, onExit) {
    if (!app) throw new Error("Trial app is not running");
    const exited = new Promise((done) => app.once("close", done));
    const path = join(root, "relaunch.json");
    await app.evaluate(({ app: electronApp }, target) => {
        electronApp.relaunch = (options) => process.getBuiltinModule("fs").writeFileSync(target, JSON.stringify(options ?? {}));
    }, path);
    return async () => {
        let timer;
        try {
            await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("App did not exit for update")), 120_000); })]);
        } finally { clearTimeout(timer); }
        onExit(app);
        return JSON.parse(readFileSync(path, "utf8"));
    };
}

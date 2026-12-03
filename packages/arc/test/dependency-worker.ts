import { existsSync, writeFileSync } from "node:fs";
import { openArcStore } from "../src/index.ts";

const [file, task, dependency, own, peer] = process.argv.slice(2) as [string, string, string, string, string];
const store = openArcStore({ path: file, account: "nash", place: "mbp" });
try {
    writeFileSync(own, "ready");
    const deadline = Date.now() + 3000;
    while (!existsSync(peer)) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for peer");
        await Bun.sleep(2);
    }
    try {
        store.addDependency(task, dependency);
        console.log("added");
    } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("cycle")) throw error;
        console.log("cycle");
    }
} finally {
    store.close();
}

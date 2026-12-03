import { existsSync, writeFileSync } from "node:fs";
import { openArcStore, runIdempotentArcOperation } from "../src/index.ts";

const [file, key, role, entered, attempting] = process.argv.slice(2) as [string, string, string, string, string];
const store = openArcStore({ path: file, account: "nash", place: "mbp" });
const createTask = store.createTask;
try {
    if (role === "first") {
        const deadline = Date.now() + 10000;
        while (!existsSync(attempting + ".ready")) {
            if (Date.now() > deadline) throw new Error("Timed out waiting for second connection");
            Bun.sleepSync(2);
        }
        store.createTask = (...args) => {
            const result = createTask(...args);
            writeFileSync(entered, "entered");
            const deadline = Date.now() + 10000;
            while (!existsSync(attempting)) {
                if (Date.now() > deadline) throw new Error("Timed out waiting for competing attempt");
                Bun.sleepSync(2);
            }
            Bun.sleepSync(250);
            return result;
        };
    } else {
        writeFileSync(attempting + ".ready", "ready");
        const deadline = Date.now() + 10000;
        while (!existsSync(entered)) {
            if (Date.now() > deadline) throw new Error("Timed out waiting for first attempt");
            Bun.sleepSync(2);
        }
        writeFileSync(attempting, "attempting");
    }
    const ports = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    console.log(JSON.stringify(runIdempotentArcOperation(ports, "create_task", { input: { title: "Concurrent" } }, { key, subject: "captain" })));
} finally {
    store.close();
}

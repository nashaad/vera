import { createInterface } from "node:readline";
import { readSessionSeed } from "../../../src/host/agent-registry/helpers.ts";
import { WorkerSessionStore } from "../../../src/host/worker/session.ts";

const path = process.argv[2];
if (path === undefined) throw new Error("Missing session path");
const seed = await readSessionSeed(path);
const worker = WorkerSessionStore.seed(path, seed.header);
worker.applyCommittedLines(seed.lineCount);
const input = createInterface({ input: process.stdin });
const replies = input[Symbol.asyncIterator]();
worker.setAppender(async (record) => {
    process.stdout.write(`${JSON.stringify(record)}\n`);
    const reply = await replies.next();
    if (reply.done) throw new Error("Host closed before acknowledging the record");
    const line = Number(reply.value);
    if (!Number.isSafeInteger(line) || line < 1) throw new Error("Invalid host acknowledgement");
    return line;
});
await worker.appendName("Worker map");
input.close();

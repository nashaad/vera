import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { runHeadlessLoop } from "../../src/engine/run-turn.ts";
import { emptyUsage, type ModelAdapter, type ModelRequest } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "./faux-adapter.ts";

const path = process.argv[2];
if (path === undefined) throw new Error("Session path is required.");
const store = await SessionStore.open(path);
let sent: ModelRequest | undefined;
const faux = new FauxAdapter([{
    role: "assistant", content: [{ type: "text", text: "The hold is secure." }],
    source: { provider: "faux", api: "scripted", model: "test" },
    usage: emptyUsage(), stopReason: "stop",
}]);
const adapter: ModelAdapter = { stream(request) { sent = request; return faux.stream(request); } };
const channel = createInProcessChannel();
void runHeadlessLoop(channel.engine, adapter, "test", undefined, { approvalMode: "auto" }, {
    sessionStore: store,
    readModelSettings: () => ({ model: "test", contextWindow: 200_000 }),
    readApprovalMode: () => "auto", updateApprovalMode: async () => undefined,
    router: { updateModelSettings: async () => undefined },
});
channel.client.send({ type: "prompt", content: "Check the hold" });
for (;;) {
    const update = await channel.client.receive(AbortSignal.timeout(10_000));
    if (update.type === "turn_finished") break;
}
if (sent === undefined) throw new Error("The adapter did not receive a request.");
console.log(JSON.stringify(sent.messages));

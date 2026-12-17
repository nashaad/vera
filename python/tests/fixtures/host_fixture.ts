// Serves a test host under VERA_HOME. Stdin commands: "working", "idle", "quit". Each is acknowledged with "done".
import { ResidentAgent } from "../../../src/host/resident-agent.ts";
import { defaultHostLockPath, defaultHostSocketPath } from "../../../src/host/lockfile.ts";
import { HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT } from "../../../src/host/capabilities.ts";
import { startHostServer } from "../../../src/host/server.ts";

type EngineInput = Parameters<ResidentAgent["engine"]["send"]>[0];

const AGENT_ID = "agent-python";
const home = process.env.VERA_HOME;
if (home === undefined) throw new Error("VERA_HOME must name the test home");

const agent = new ResidentAgent(AGENT_ID, "/work/python");
const server = await startHostServer({
    socketPath: defaultHostSocketPath(home),
    lockPath: defaultHostLockPath(home),
    capabilities: [HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT],
    findAgent: (id: string) => (id === AGENT_ID ? agent : undefined),
    readBackgroundCommandCount: () => 0,
});

function emit(update: unknown): void {
    agent.engine.send(update as EngineInput);
}

process.stdout.write(`ready ${AGENT_ID}\n`);

const lines = console[Symbol.asyncIterator]();
for (;;) {
    const next = await lines.next();
    if (next.done === true) break;
    const command = next.value.trim();
    if (command === "quit") break;
    if (command === "working") {
        emit({ type: "status", state: "working", seq: agent.sequence + 1 });
    } else if (command === "idle") {
        emit({ type: "status", state: "idle", seq: agent.sequence + 1 });
        emit({ type: "turn_finished", seq: agent.sequence + 1 });
    }
    process.stdout.write("done\n");
}

agent.close();
await server.close();

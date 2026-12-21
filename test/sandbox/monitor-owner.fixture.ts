import { sandboxSessionSuffix } from "../../src/sandbox/attribution.ts";
import { SandboxManager } from "../../src/sandbox/manager.ts";

const [guardPath, workspace] = process.argv.slice(2);
if (guardPath === undefined || workspace === undefined) {
    throw new Error("usage: monitor-owner.fixture.ts <guard> <workspace>");
}

const logged: string[] = [];
const sandbox = new SandboxManager({
    guardPath,
    config: () => ({ enabled: true, network: "open", allowed_domains: [] }),
    permissionRules: () => [],
    log: (entry) => logged.push(entry.type),
});
const preparation = await sandbox.prepare({
    command: "true",
    cwd: workspace,
    env: {},
    workspace,
    sessionId: "owner",
    toolCallId: "call-1",
});
if (preparation.prepared === undefined) {
    throw new Error("the fixture command was not wrapped");
}
const suffix = sandboxSessionSuffix(preparation.prepared.argv);
if (suffix === undefined) {
    throw new Error("the wrapped command carries no session suffix");
}
const monitor = logged.includes("sandbox_monitor_unconfirmed") ? "unconfirmed" : "confirmed";
console.log(`READY ${suffix} ${monitor}`);
setInterval(() => undefined, 1 << 30);

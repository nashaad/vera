import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCliMain } from "../../clients/cli/main.ts";
import { HOST_CAPABILITIES, HOST_CAPABILITY_SESSION_UNATTENDED } from "../../src/host/capabilities.ts";
import { createHostLockfile, type HostLockfile } from "../../src/host/lockfile.ts";
import { HOST_PROTOCOL_VERSION, requestHostIdentity } from "../../src/host/protocol.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("stdio --unattended is refused by a host without session.unattended.v1 and sends no create request", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-unattended-refusal-"));
    const workspace = join(home, "workspace");
    mkdirSync(workspace);
    mkdirSync(join(home, "runtime"));
    const previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    const socketPath = join(home, "runtime", "host.sock");
    const identity = {
        type: "host_identity", pid: 102, started_at: "2026-01-01T00:00:00.000Z",
        protocol_version: HOST_PROTOCOL_VERSION, build_id: thisProcessBuildId(),
        capabilities: HOST_CAPABILITIES.filter((capability) => capability !== HOST_CAPABILITY_SESSION_UNATTENDED),
    };
    const requests: string[] = [];
    const server = createServer((socket) => {
        let buffer = "";
        socket.setEncoding("utf8");
        socket.on("data", (data: string) => {
            buffer += data;
            const newline = buffer.indexOf("\n");
            if (newline < 0) return;
            const request = JSON.parse(buffer.slice(0, newline)) as { type: string };
            requests.push(request.type);
            if (request.type === "host_identity") socket.end(`${JSON.stringify(identity)}\n`);
            else socket.destroy();
        });
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
    const base = createHostLockfile({
        path: join(home, "runtime", "host.json"), socketPath, pid: identity.pid,
        startedAt: identity.started_at, buildId: identity.build_id,
        inspectSocket: async (path) => requestHostIdentity(path),
    });
    await base.publish();
    const lockfile: HostLockfile = {
        publish: () => base.publish(),
        read: () => base.read(),
        readWithIdentity: () => base.readWithIdentity!(),
        diagnose: () => base.diagnose!(),
    };
    let out = "";
    let err = "";
    try {
        const code = await runCliMain(["stdio", "--workspace", workspace, "--unattended"], {
            hostLockfile: lockfile,
            stdout: { write: (text: string) => { out += text; } },
            stderr: { write: (text: string) => { err += text; } },
        });
        expect(code).toBe(1);
        expect(err).toContain("The running Vera host does not support --unattended.");
        expect(out).toBe("");
        expect(requests).toContain("host_identity");
        expect(requests).not.toContain("create_agent");
    } finally {
        server.close();
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        rmSync(home, { recursive: true, force: true });
    }
});

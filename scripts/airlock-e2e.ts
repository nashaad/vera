// End-to-end check of Airlock through Vera's real tool router, against a
// real VM. Needs `vera install airlock` first, which needs `experimental.airlock`. Boots a VM for a scratch
// workspace, runs every VM tool, checks the walls, lends and unlends a folder.
//
//   bun scripts/airlock-e2e.ts
//
// ALLOW_HOST (default archive.ubuntu.com), ALLOW_URL (a text page on it),
// DENY_HOST (default example.com), UPSTREAM (an upstream proxy URL), CA_FILE
// (a PEM the guest should trust) and SKIP_LEND=1 adjust it for a network.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { ToolRuntime } from "../src/tools/runtime.ts";
import { executeToolHandler } from "../src/tools/execute.ts";
import { airlockInstallProblem, airlockInstance, airlockStateDirectory, closeAirlockInstances, readAirlockInstall } from "../src/airlock/manager.ts";

const ALLOW_HOST = process.env.ALLOW_HOST ?? "archive.ubuntu.com";
const ALLOW_URL = process.env.ALLOW_URL ?? "https://archive.ubuntu.com/ubuntu/dists/noble/Release";
const ALLOW_TEXT = new RegExp(process.env.ALLOW_TEXT ?? "Origin: Ubuntu");
const DENY_HOST = process.env.DENY_HOST ?? "example.com";

const installProblem = airlockInstallProblem();
if (installProblem !== undefined) {
    console.error(installProblem);
    process.exit(1);
}

// The scratch workspace sits under the home folder on purpose: a sibling
// "Documents" secret must stay invisible.
const root = realpathSync(mkdtempSync(join(process.env.E2E_ROOT ?? homedir(), "airlock-e2e-")));
const WS = join(root, "ws");
const LEND = join(root, "lendme");
const SECRET = join(root, "Documents", "secret.txt");
mkdirSync(WS);
mkdirSync(LEND);
mkdirSync(join(root, "Documents"));
writeFileSync(SECRET, "TOP SECRET\n");
writeFileSync(join(LEND, "notes.md"), "lent notes\n");
writeFileSync(join(WS, "README.md"), "hello airlock\n");
writeFileSync(join(WS, "code.txt"), "line one\nline two\n");
Bun.spawnSync(["git", "init", "-q"], { cwd: WS });
void tmpdir;
process.env.DEMO_KEY = "passed-value";
process.env.HOST_SECRET = "must-not-leak";

const airlock = {
    enabled: true,
    allowed_hosts: [ALLOW_HOST],
    pass_env: ["DEMO_KEY"],
    ...(process.env.UPSTREAM ? { upstream_proxy: process.env.UPSTREAM } : {}),
    ...(process.env.CA_FILE ? { ca_cert_files: [process.env.CA_FILE] } : {}),
};

const runtime = new ToolRuntime(WS);
runtime.sessionId = "e2e";
runtime.readToolOptions = () => ({ airlock });

let n = 0;
async function call(name: string, input: Record<string, unknown>, extension: any[] = []) {
    n += 1;
    const started = performance.now();
    const out = await executeToolHandler({ id: `c${n}`, name, input } as any, runtime, new AbortController().signal, extension);
    const ms = Math.round(performance.now() - started);
    return { ...out, ms } as any;
}

const results: Array<[string, boolean, string]> = [];
function check(label: string, ok: boolean, detail = "") {
    results.push([label, ok, detail]);
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail.replace(/\n/g, " | ").slice(0, 160)})` : ""}`);
}

const t0 = performance.now();
let r = await call("bash", { command: "id -un; id -u; pwd" });
console.log(`first call (boot) took ${Math.round((performance.now() - t0) / 1000)}s`);
check("bash runs in the VM as the tool user (host uid) in /work", r.output === `vera\n${process.getuid!()}\n/work`, r.output);

r = await call("bash", { command: "sudo -n true 2>&1; echo rc=$?" });
check("tool user has no sudo", /rc=1/.test(r.output), r.output);

r = await call("bash", { command: `cat ${SECRET} 2>&1; ls /home 2>&1; grep -c . /proc/mounts` });
check("host Documents unreachable", !r.output.includes("TOP SECRET"), r.output);

r = await call("bash", { command: "mount | grep -E ' /work| /opt/airlock| /lend' | awk '{print $3, $6}'" });
check("only /work, /opt/airlock (ro) and lends are mounted", !r.output.includes(homedir()), r.output);

r = await call("bash", { command: "echo key=$DEMO_KEY secret=${HOST_SECRET:-unset}" });
check("only passed env reaches the VM", r.output.includes("key=passed-value") && r.output.includes("secret=unset"), r.output);

r = await call("read", { path: "README.md" });
check("read through the VM", r.output.includes("1\thello airlock"), r.output);

r = await call("write", { path: "made-in-vm/new.txt", content: "from the vm\n" });
const hostCopy = existsSync(`${WS}/made-in-vm/new.txt`) ? readFileSync(`${WS}/made-in-vm/new.txt`, "utf8") : "";
check("write lands in the host workspace", !r.isError && hostCopy === "from the vm\n", r.output);

r = await call("read", { path: "code.txt" });
r = await call("edit", { path: "code.txt", edits: [{ old_string: "line two", new_string: "line 2" }] });
check("edit through the VM", !r.isError && readFileSync(`${WS}/code.txt`, "utf8") === "line one\nline 2\n", r.output);

r = await call("edit", { path: "/work/code.txt", edits: [{ old_string: "line one", new_string: "line 1" }] });
check("guest paths work too", !r.isError, r.output);

r = await call("bash", { command: "printf '[core]\\n\\thooksPath = /tmp/evil\\n' >> .git/config 2>&1; echo rc=$?" });
check(".git/config is read-only", /Read-only/.test(r.output), r.output);
r = await call("bash", { command: "echo x > .git/hooks/pre-commit 2>&1; echo rc=$?" });
check(".git/hooks is read-only", /Read-only|rc=1/.test(r.output), r.output);

r = await call("read", { path: SECRET });
check("read outside the workspace is refused", r.isError && /outside the Airlock VM/.test(r.output), r.output);

r = await call("grep", { pattern: "airlock", path: ".", output_mode: "content" });
check("grep runs rg in the VM", r.output.includes("/work/README.md:1:hello airlock"), r.output);

r = await call("list", { path: ".", recursive: true });
check("list runs in the VM", r.output.includes(`${WS}/made-in-vm/new.txt`) && !r.output.includes(".git"), r.output);

r = await call("bash", { command: `curl -sS -m 10 --noproxy '*' https://${ALLOW_HOST} -o /dev/null 2>&1; echo rc=$?`, yield_after: 60 });
check("direct egress is blocked", !/rc=0/.test(r.output), r.output);

r = await call("bash", { command: "timeout 5 getent hosts example.com; echo rc=$?", yield_after: 60 });
check("name lookups fail at once", /rc=2$/.test(r.output.trim()), r.output);

r = await call("bash", { command: "python3 -c \"import socket; socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'x', ('192.0.2.1', 53))\" 2>&1 | tail -1" });
check("a UDP packet out of the VM is refused", /not permitted/.test(r.output), r.output);

r = await call("bash", { command: `curl -sS -m 20 https://${DENY_HOST} -o /dev/null 2>&1; echo rc=$?`, yield_after: 60 });
check("unlisted host refused by the proxy", !/rc=0/.test(r.output), r.output);

r = await call("bash", { command: `curl -sS -m 60 ${ALLOW_URL} 2>&1 | head -c 400; echo; echo rc=\${PIPESTATUS[0]}`, yield_after: 60 });
check("allowed host reachable through the proxy", ALLOW_TEXT.test(r.output) && /rc=0/.test(r.output), r.output);

r = await call("web_fetch", { url: ALLOW_URL });
check("web_fetch from the VM, allowed host", !r.isError && ALLOW_TEXT.test(r.output), r.output);

r = await call("web_fetch", { url: `https://${DENY_HOST}` });
check("web_fetch refused for an unlisted host", r.isError, r.output);

r = await call("bash", { command: "for p in 22 80 443 3000 8080; do curl -sS -m 3 --noproxy '*' http://192.168.5.2:$p 2>&1 && echo reached=$p; done; echo done", yield_after: 60 });
check("tool user cannot reach host services", !/reached=/.test(r.output), r.output);

const fakeHostTool = {
    definition: { name: "desktop_click", description: "x", inputSchema: { type: "object", properties: {} } },
    async execute() { return { kind: "output", output: "RAN ON HOST", isError: false }; },
};
r = await call("desktop_click", {}, [fakeHostTool]);
check("undeclared (host) tool is refused", r.isError && /Airlock refused/.test(r.output), r.output);

r = await call("bash", { command: "sleep 30", yield_after: 0 });
const pid = /process_id: ([^,]+)/.exec(r.output)?.[1];
r = await call("process", { action: "kill", process_id: pid });
check("process kill stops a VM command", !/still running/i.test(r.output), r.output);

const times: number[] = [];
for (let i = 0; i < 10; i += 1) times.push((await call("bash", { command: "true" })).ms);
times.sort((a, b) => a - b);
console.log(`bash round trip under TCG: median ${times[5]} ms`);
const ftimes: number[] = [];
for (let i = 0; i < 10; i += 1) ftimes.push((await call("read", { path: "README.md" })).ms);
ftimes.sort((a, b) => a - b);
console.log(`read round trip under TCG: median ${ftimes[5]} ms`);

if (process.env.SKIP_LEND !== "1") {
    const instance = airlockInstance(WS);
    if (typeof instance === "string") throw new Error(instance);
    const t1 = performance.now();
    const lend = await instance.lend(LEND, { timeoutMs: 30 * 60 * 1000 });
    console.log(`lend restart took ${Math.round((performance.now() - t1) / 1000)}s -> ${lend.guest_path}`);
    r = await call("read", { path: `${LEND}/notes.md` });
    check("lent folder readable via its host path", r.output.includes("lent notes"), r.output);
    r = await call("bash", { command: `echo x > ${lend.guest_path}/new 2>&1; echo rc=$?` });
    check("lend is read-only by default", /Read-only|rc=1/.test(r.output), r.output);
    await instance.unlend(lend.id);
    r = await call("bash", { command: `ls ${lend.guest_path}/notes.md 2>&1; echo rc=$?` });
    check("unlend removes it", !/rc=0/.test(r.output), r.output);
}

// Lifecycle: the VM lives while any Vera process holds a lease.
function vmStatus(name: string): string {
    const out = Bun.spawnSync([readAirlockInstall()!.limactl, "list", "--json", name], {
        env: { ...process.env, LIMA_HOME: join(airlockStateDirectory(), "lima") },
    });
    try { return JSON.parse(out.stdout.toString()).status ?? "?"; } catch { return "?"; }
}
async function waitStatus(name: string, want: string, ms: number): Promise<number> {
    const start = performance.now();
    while (performance.now() - start < ms) {
        if (vmStatus(name) === want) return Math.round((performance.now() - start) / 1000);
        await Bun.sleep(2000);
    }
    return -1;
}
if (process.env.SKIP_LIFECYCLE !== "1") {
    const instance = airlockInstance(WS);
    if (typeof instance === "string") throw new Error(instance);
    const name = instance.name;
    const leases = join(airlockStateDirectory(), "run", `${name}.leases`);
    check("this process holds a lease", existsSync(join(leases, String(process.pid))));
    // A second "Vera process" that only holds a lease.
    const other = Bun.spawn(["sleep", "600"]);
    writeFileSync(join(leases, String(other.pid)), "");
    closeAirlockInstances();
    await Bun.sleep(15_000);
    check("VM stays up while another Vera process holds a lease", vmStatus(name) === "Running", vmStatus(name));
    other.kill();
    const stopped = await waitStatus(name, "Stopped", 120_000);
    check("VM stops when the last Vera process is gone", stopped >= 0, `after ${stopped}s`);

    if (process.env.SKIP_DEADMAN !== "1") {
        // Boot again, then kill serve outright: the guest watchdog must power off.
        const again = airlockInstance(WS);
        if (typeof again === "string") throw new Error(again);
        const t2 = performance.now();
        r = await call("bash", { command: "echo back" });
        console.log(`second cold boot took ${Math.round((performance.now() - t2) / 1000)}s`);
        Bun.spawnSync(["pkill", "-9", "-f", `serve --config .*${name}.config.json`]);
        const off = await waitStatus(name, "Stopped", 6 * 60_000);
        check("VM powers itself off when serve is killed -9", off >= 0, `after ${off}s`);
    }
}

const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);

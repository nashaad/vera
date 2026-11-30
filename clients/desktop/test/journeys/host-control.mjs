import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { hostRequest } from "../trial.mjs";

export function processes() {
    let output;
    try {
        output = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,lstart=,command="], { encoding: "utf8" });
    } catch (error) {
        if (error.signal !== "SIGINT") throw error;
        output = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,lstart=,command="], { encoding: "utf8" });
    }
    return output.split("\n").flatMap((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(line);
        return match ? [{ pid: Number(match[1]), parent: Number(match[2]), started: match[3], command: match[4] }] : [];
    });
}

export function recordedHost(home, rows) {
    try {
        const record = JSON.parse(readFileSync(join(home, "runtime/host.json"), "utf8"));
        const row = rows.find((item) => item.pid === record.pid);
        const socket = relative(home, record.socket_path);
        if (row && /(?:^|\s)--vera-role=host(?:\s|$)/.test(row.command)
            && socket && !isAbsolute(socket) && !socket.startsWith("..")
            && Math.abs(Date.parse(row.started) - Date.parse(record.started_at)) < 2000) {
            return { ...record, started: row.started, row };
        }
    } catch {}
}

export async function hostIdentity(home, rows) {
    const record = recordedHost(home, rows);
    if (!record) throw new Error("Trial host is not recorded");
    const identity = await hostRequest(record.socket_path, { type: "host_identity" }, (entry) => entry.type === "host_identity");
    if (identity.pid !== record.pid || identity.started_at !== record.started_at) throw new Error("Trial host identity mismatch");
    return identity;
}

export async function checkedKillHost(home, hostPid, hosts, signal) {
    if (!Object.hasOwn(process.env, "CI")) throw new Error("Forced host termination runs only in CI");
    const record = recordedHost(home, processes());
    if (!record || record.pid !== hostPid || hosts.get(hostPid)?.started !== record.started) throw new Error("Trial host process identity changed");
    const identity = await hostIdentity(home, processes());
    if (identity.pid !== record.pid || identity.started_at !== record.started_at) throw new Error("Trial host identity mismatch");
    const environment = execFileSync("/bin/ps", ["eww", "-p", String(record.pid), "-o", "command="], { encoding: "utf8" });
    if (!environment.split(/\s+/).includes(`VERA_HOME=${home}`)) throw new Error("Trial host VERA_HOME mismatch");
    const current = recordedHost(home, processes());
    if (!current || current.pid !== record.pid || current.started !== record.started || current.started_at !== record.started_at) throw new Error("Trial host process identity changed");
    signal(record.pid);
}

export async function waitForHost(home, sample, hosts, tracked) {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
        try {
            const record = recordedHost(home, sample());
            if (record) {
                const identity = await hostRequest(record.socket_path, { type: "host_identity" }, (result) => result.type === "host_identity");
                if (identity.pid !== record.pid || identity.started_at !== record.started_at) throw new Error("Trial host identity mismatch");
                hosts.set(record.pid, record);
                tracked.set(record.pid, record.row);
                sample();
                return record.pid;
            }
        } catch {}
        await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error("Trial host did not start within 120 seconds");
}

export async function checkOllama({ home, hostStart, ollamaHost, reportDir, id }) {
    const logPath = join(home, "runtime/logs/host.jsonl");
    let discovery;
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (existsSync(logPath)) {
            discovery = readFileSync(logPath, "utf8").split("\n").flatMap((line) => {
                try { const entry = JSON.parse(line); return entry.type === "ollama_discovery_unavailable" ? [entry] : []; } catch { return []; }
            }).findLast((entry) => entry.host === ollamaHost && Date.parse(entry.timestamp) >= Date.parse(hostStart) - 2000);
        }
        if (discovery) break;
        await new Promise((done) => setTimeout(done, 100));
    }
    if (!discovery) throw new Error(`Trial host did not report Ollama discovery failure at ${ollamaHost}; OLLAMA_HOST was not propagated`);
    if (existsSync(join(home, "runtime/cache/ollama.json"))) throw new Error("Trial unexpectedly saved an Ollama model list");
    const refreshPath = join(home, "runtime/cache/catalog-refresh/ollama.json");
    let refresh;
    if (existsSync(join(home, "runtime/cache/catalog-refresh")) && !existsSync(refreshPath)) {
        for (let attempt = 0; attempt < 30 && !existsSync(refreshPath); attempt += 1) await new Promise((done) => setTimeout(done, 100));
        if (!existsSync(refreshPath)) throw new Error("Trial Ollama catalog refresh did not record a failure");
    }
    if (existsSync(refreshPath)) {
        refresh = JSON.parse(readFileSync(refreshPath, "utf8"));
        if (refresh.outcome !== "failure" || refresh.hasSavedList !== false) throw new Error("Trial Ollama catalog refresh did not record a failure without a saved list");
    }
    writeFileSync(join(reportDir, `${id}-ollama.json`), JSON.stringify({ host: discovery.host, outcome: "failure", savedList: false, refresh: refresh ?? null }, null, 4));
}

export async function stopHost(home, record) {
    if (!record || !resolve(record.socket_path).startsWith(`${resolve(home)}/`)) throw new Error("Refusing to stop an unverified host");
    const row = processes().find((entry) => entry.pid === record.pid);
    if (!row || row.started !== record.started) throw new Error("Trial host process identity changed");
    const identity = await hostRequest(record.socket_path, { type: "host_identity" }, (entry) => entry.type === "host_identity");
    if (identity.pid !== record.pid || identity.started_at !== record.started_at) throw new Error("Trial host identity mismatch");
    const result = await hostRequest(record.socket_path, { type: "stop_host", pid: identity.pid, started_at: identity.started_at }, (entry) => entry.type !== "stop_host_waiting", 15_000);
    if (result.type !== "stop_host_stopped") throw new Error("Trial host refused stop_host");
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        if (!processes().some((item) => item.pid === record.pid && item.started === record.started)) return;
        await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Trial host ${record.pid} did not stop`);
}

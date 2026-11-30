import { appendFileSync } from "node:fs";
import { processes, recordedHost } from "./host-control.mjs";
import { auditProcesses } from "./process-audit.mjs";

export function createProcessWatch({ root, home, repository, quitLog, watchFailures, notes }) {
    const tracked = new Map();
    const hosts = new Map();
    let quitPending;
    function sample() {
        const rows = processes();
        const roots = new Set(rows.filter((row) => tracked.get(row.pid)?.started === row.started).map((row) => row.pid));
        for (const row of rows) if (row.command.includes(root)) roots.add(row.pid);
        let changed = true;
        while (changed) {
            changed = false;
            for (const row of rows) if (roots.has(row.parent) && !roots.has(row.pid)) { roots.add(row.pid); changed = true; }
        }
        for (const row of rows) if (roots.has(row.pid)) tracked.set(row.pid, row);
        const record = recordedHost(home, rows);
        if (record) {
            hosts.set(record.pid, record);
            tracked.set(record.pid, record.row);
        }
        if (quitPending) {
            const live = new Map(rows.map((row) => [row.pid, row.started]));
            for (const [pid, started] of quitPending) {
                if (live.get(pid) !== started) {
                    appendFileSync(quitLog, `${new Date().toISOString()} process-exit pid=${pid}\n`);
                    quitPending.delete(pid);
                }
            }
        }
        return rows;
    }
    async function inspectProcesses() {
        const live = new Map(processes().map((row) => [row.pid, row.started]));
        const active = [...tracked.values()].filter((row) => live.get(row.pid) === row.started);
        const activeHosts = [...hosts.values()].filter((host) => live.get(host.pid) === host.started).map((host) => host.pid);
        const result = await auditProcesses(active, repository, activeHosts);
        watchFailures.push(...result.findings);
        for (const note of result.notes) notes.add(note);
    }
    function beginQuit() {
        const live = sample();
        quitPending = new Map(live.filter((row) => tracked.get(row.pid)?.started === row.started).map((row) => [row.pid, row.started]));
    }
    async function waitForExit() {
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
            const rows = sample();
            const remaining = rows.filter((row) => row.command.includes(root) || tracked.get(row.pid)?.started === row.started);
            if (!remaining.length) return;
            await new Promise((done) => setTimeout(done, 100));
        }
        throw new Error("Trial processes did not exit");
    }
    return { tracked, hosts, sample, inspectProcesses, beginQuit, waitForExit };
}

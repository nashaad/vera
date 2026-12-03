import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stopTrialHost } from "../trial.mjs";
import { processes } from "./host-control.mjs";

export async function cleanupTrial({ ctx, root, home, hosts, tracked, sample, timer, quitLog, reportDir, id, startupUnverified }) {
    const errors = [];
    try { await ctx.quit(); } catch (error) { errors.push(`App quit: ${error.message}`); }
    const hostRecord = join(home, "runtime/host.json");
    if (existsSync(hostRecord)) {
        try {
            const record = JSON.parse(readFileSync(hostRecord, "utf8"));
            if (!hosts.has(record.pid)) hosts.set(record.pid, record);
        } catch (error) { errors.push(`Host record: ${error.message}`); }
    }
    clearInterval(timer);
    let remaining = [];
    const failures = new Map();
    const minimum = Date.now() + (startupUnverified ? 15_000 : 500);
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
        let rows = sample();
        for (const record of hosts.values()) {
            const row = rows.find((item) => item.pid === record.pid);
            if (!row || (record.started && row.started !== record.started)) continue;
            try {
                await stopTrialHost(home, record);
                failures.delete(record.pid);
            } catch (error) { failures.set(record.pid, error.message); }
        }
        rows = processes();
        remaining = rows.filter((row) => row.command.includes(root) || tracked.get(row.pid)?.started === row.started);
        if (!remaining.length && Date.now() >= minimum) break;
        await new Promise((done) => setTimeout(done, 100));
    }
    for (const [pid, reason] of failures) if (remaining.some((row) => row.pid === pid)) errors.push(`Host stop ${pid}: ${reason}`);
    sample();
    if (existsSync(quitLog)) copyFileSync(quitLog, join(reportDir, `${id}-quit.log`));
    if (remaining.length) errors.push(`Remaining processes: ${JSON.stringify(remaining)}`);
    if (errors.length) throw new Error(`${errors.join("; ")}; retained ${root}`);
    rmSync(root, { recursive: true, force: true });
}

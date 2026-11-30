import { execFile } from "node:child_process";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

function inside(file, root) {
    const relative = path.relative(root, file);
    return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function loopback(address) {
    const version = isIP(address);
    if (version === 4) return address.split(".")[0] === "127";
    if (version !== 6) return false;
    const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    if (normalized === "::1") return true;
    const mapped = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    return mapped !== null && (parseInt(mapped[1], 16) >> 8) === 127;
}

function endpoint(value) {
    const match = value.match(/^(?:\[([^\]]+)\]|(.+)):(\d+)$/);
    if (!match) return null;
    const address = match[1] || match[2];
    return isIP(address) ? address : null;
}

function inspect(output, pid, roots, owner) {
    const findings = [];
    const notes = [];
    let currentPid = null;
    let file = null;
    let sawPid = false;
    function finish() {
        if (!file) return;
        if (file.name && path.isAbsolute(file.name)) {
            for (const root of roots) {
                if (inside(file.name, root)) findings.push(`pid ${pid}: open file ${file.name}`);
            }
        }
        if (file.protocol === "TCP" && file.state === "ESTABLISHED") {
            const parts = (file.name || "").split("->");
            const local = parts.length === 2 ? endpoint(parts[0]) : null;
            const remote = parts.length === 2 ? endpoint(parts[1]) : null;
            if (!local || !remote) findings.push(`pid ${pid}: cannot parse established TCP connection ${file.name || "(missing address)"}`);
            else if (!loopback(local) || !loopback(remote)) {
                const message = `${owner.label} pid ${pid}: non-loopback TCP connection ${file.name}`;
                (owner.allowed ? notes : findings).push(message);
            }
        }
    }
    for (const raw of output.split("\0")) {
        const field = raw.replace(/^\n+/, "");
        if (!field) continue;
        const value = field.slice(1);
        switch (field[0]) {
            case "p":
                finish();
                file = null;
                currentPid = Number(value);
                if (currentPid !== pid || sawPid) findings.push(`pid ${pid}: unexpected lsof process record`);
                sawPid = true;
                break;
            case "f":
                finish();
                if (currentPid !== pid) findings.push(`pid ${pid}: lsof file without process`);
                file = {};
                break;
            case "n":
                if (file) file.name = value;
                break;
            case "P":
                if (file) file.protocol = value;
                break;
            case "T":
                if (file && value.startsWith("ST=")) file.state = value.slice(3);
                break;
        }
    }
    finish();
    if (!sawPid) findings.push(`pid ${pid}: missing lsof process record`);
    return { findings, notes };
}

function ownerFor(row, rows, hostPids) {
    const seen = new Set();
    let current = row;
    let reachesHost = false;
    while (current) {
        if (seen.has(current.pid)) return { label: "unknown", allowed: false };
        seen.add(current.pid);
        if (/(?:^|\s)--type=utility(?:\s|$)/.test(current.command)) {
            return { label: "task worker or utility process", allowed: false };
        }
        if (hostPids.includes(current.pid)) {
            reachesHost = true;
            break;
        }
        const parent = rows.get(current.parent);
        if (!parent) break;
        if (Date.parse(parent.started) > Date.parse(current.started)) return { label: "unknown", allowed: false };
        current = parent;
    }
    if (!reachesHost) return { label: "unknown", allowed: false };
    const role = /(?:^|\s)--vera-role=([a-z-]+)(?:\s|$)/.exec(row.command)?.[1];
    return { label: hostPids.includes(row.pid) ? "host" : role || "host descendant", allowed: true };
}

export async function auditProcesses(tracked, checkout, hostPids) {
    if (!Array.isArray(tracked) || typeof checkout !== "string" || !path.isAbsolute(checkout) || !Array.isArray(hostPids) || hostPids.some((pid) => !Number.isSafeInteger(pid) || pid <= 0)) {
        return { findings: ["process audit: invalid arguments"], notes: [] };
    }
    let home;
    try {
        home = os.userInfo().homedir;
        if (!path.isAbsolute(home)) throw new Error("home is not absolute");
    } catch (error) {
        return { findings: [`process audit: cannot determine real home: ${error.message}`], notes: [] };
    }
    const roots = [checkout, path.join(home, ".vera"), path.join(home, ".local"), path.join(home, "Library/Application Support/Vera")].map(root => path.resolve(root));
    const findings = [];
    const notes = [];
    const rows = new Map();
    const ambiguous = new Set();
    for (const row of tracked) {
        if (!row || !Number.isSafeInteger(row.pid) || row.pid <= 0 || !Number.isSafeInteger(row.parent) || row.parent < 0 || typeof row.started !== "string" || !Number.isFinite(Date.parse(row.started)) || typeof row.command !== "string" || !row.command.trim()) {
            findings.push("process audit: invalid process identity record");
            continue;
        }
        if (rows.has(row.pid)) {
            ambiguous.add(row.pid);
            findings.push(`pid ${row.pid}: ambiguous process identity`);
        } else rows.set(row.pid, row);
    }
    for (const pid of ambiguous) rows.delete(pid);
    for (const [pid, row] of rows) {
        try {
            const { stdout, stderr } = await run("/usr/sbin/lsof", ["-nP", "-p", String(pid), "-F0pcftnPT"], { maxBuffer: 32 * 1024 * 1024 });
            if (stderr) findings.push(`pid ${pid}: lsof error: ${stderr.trim()}`);
            const result = inspect(stdout, pid, roots, ownerFor(row, rows, hostPids));
            findings.push(...result.findings);
            notes.push(...result.notes);
        } catch (error) {
            if (error.code === 1 && !error.stdout && !error.stderr) {
                try {
                    const result = await run("/bin/ps", ["-p", String(pid), "-o", "pid="]);
                    if (!result.stdout.trim() && !result.stderr) continue;
                    findings.push(`pid ${pid}: lsof returned no data for an existing process`);
                } catch (psError) {
                    if (psError.code === 1 && !psError.stdout && !psError.stderr) continue;
                    findings.push(`pid ${pid}: cannot verify process: ${psError.message}`);
                }
            } else {
                findings.push(`pid ${pid}: lsof failed: ${(error.stderr || error.message).trim()}`);
            }
        }
    }
    return { findings, notes };
}

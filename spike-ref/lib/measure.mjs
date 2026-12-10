// Shared measurement helpers for the project-renderer spike. Not product code.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

export function writeTrialConfig(home, port) {
    mkdirSync(join(home, "runtime", "cache"), { recursive: true });
    const model = { name: "faux-model", provider: "faux-0", model: "crow-0" };
    const assignment = { models: [model] };
    writeFileSync(join(home, "config.json"), JSON.stringify({
        schema_version: 1,
        provider: "faux-0",
        model: "crow-0",
        approval_mode: "auto",
        experimental: { projects: true },
        providers: {
            "faux-0": { protocol: "openai-chat", credential: "none", base_url: `http://127.0.0.1:${port}/v1`, max_tokens: 2048 },
        },
        models: [model],
        model_routes: {},
        reviewer_profiles: {},
        model_assignments: { snappy: assignment, eco: assignment, extra: assignment, compaction: assignment, reviewer: assignment },
        curated_models_url: "",
    }, null, 2));
    writeFileSync(join(home, "runtime", "cache", "faux-0.json"), JSON.stringify({
        schema_version: 2,
        provider: "faux-0",
        fetched_at: new Date().toISOString(),
        endpoint: `http://127.0.0.1:${port}/v1/models`,
        models: [{ id: "crow-0", label: "Crow", context_window: 64_000, tool_support: true, levels: [], pricing: { input: 1, output: 8 } }],
    }));
}

export function projectRecordPath(home, projectId) {
    return join(home, "extension-data", "vera.projects", "projects", projectId, "project.json");
}

export function readProjectRecord(home, projectId) {
    return JSON.parse(readFileSync(projectRecordPath(home, projectId), "utf8"));
}

export function writeProjectRecord(home, projectId, record) {
    writeFileSync(projectRecordPath(home, projectId), `${JSON.stringify(record, null, 2)}\n`);
}

const REPORTS = ["done", "done", "ready_for_review", "needs_you", "working"];

// Adds synthetic thread entries to the record the host wrote, so the Threads panel has a full list.
export function addSyntheticThreads(home, projectId, count) {
    const record = readProjectRecord(home, projectId);
    const have = new Set(record.sessions.map((session) => session.id));
    const now = Date.now();
    const sessions = [...record.sessions];
    for (let index = 0; index < count; index += 1) {
        const id = `thread-crow-${String(index).padStart(3, "0")}`;
        if (have.has(id)) continue;
        const status = REPORTS[index % REPORTS.length];
        sessions.push({
            id,
            role: "thread",
            values: {},
            added_at: now - index * 60_000,
            status,
            summary: `Crow thread ${index} checked the nest and reported ${"twigs, mud and feathers ".repeat(3).trim()}`,
            reported_at: now - index * 30_000,
        });
    }
    record.sessions = sessions;
    record.updated_at = now;
    writeProjectRecord(home, projectId, record);
    return sessions.length - 1;
}

export function seedProjectFiles(home, projectId, fileCount) {
    const folder = join(home, "extension-data", "vera.projects", "projects", projectId, "files");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "plan.md"), "# Plan\n\n## Open questions\n");
    writeFileSync(join(folder, "description.md"), "## Goals\n\nCrow work.\n\n## Scope\n\nNests.\n");
    for (let index = 0; index < fileCount; index += 1) {
        const name = `crow-note-${String(index).padStart(3, "0")}.md`;
        writeFileSync(join(folder, name), `# Crow ${index}\n\n${"The crow keeps the treasure in the nest. ".repeat(8)}\n`);
    }
}

export async function sample(app, label) {
    const raw = await app.evaluate(async ({ app: electronApp, BrowserWindow, webContents: allWebContents }) => {
        const window = BrowserWindow.getAllWindows()[0];
        const mainPid = window.webContents.getOSProcessId();
        const mainMemory = await process.getProcessMemoryInfo();
        const metrics = electronApp.getAppMetrics().map((entry) => ({
            pid: entry.pid,
            type: entry.type,
            name: entry.name,
            workingSetMiB: entry.memory.workingSetSize / 1024,
            privateMiB: typeof entry.memory.privateBytes === "number" ? entry.memory.privateBytes / 1024 : null,
            peakWorkingSetMiB: typeof entry.memory.peakWorkingSetSize === "number" ? entry.memory.peakWorkingSetSize / 1024 : null,
        }));
        const sum = (key) => metrics.reduce((total, entry) => total + (entry[key] ?? 0), 0);
        return {
            mainPid,
            mainProcessWorkingSetMiB: mainMemory.workingSetSize / 1024,
            mainProcessPrivateMiB: typeof mainMemory.privateBytes === "number" ? mainMemory.privateBytes / 1024 : null,
            renderer: metrics.find((entry) => entry.pid === mainPid) ?? null,
            renderers: metrics.filter((entry) => entry.type === "Tab"),
            gpu: metrics.find((entry) => entry.type === "GPU") ?? null,
            totalWorkingSetMiB: sum("workingSetMiB"),
            totalPrivateMiB: sum("privateMiB"),
            totalPeakWorkingSetMiB: sum("peakWorkingSetMiB"),
            processCount: metrics.length,
            webContents: allWebContents.getAllWebContents().length,
            metrics,
        };
    });
    const entry = {
        label,
        at: Date.now(),
        ...raw,
        rendererOsRssMiB: osRssMiB(raw.mainPid),
    };
    console.log(`[${label}] renderer ws ${entry.renderer?.workingSetMiB.toFixed(1)} MiB (rss ${entry.rendererOsRssMiB.toFixed(1)}), ` +
        `gpu ws ${entry.gpu?.workingSetMiB.toFixed(1)} MiB, total ws ${entry.totalWorkingSetMiB.toFixed(1)} MiB, ` +
        `${entry.processCount} procs, ${entry.webContents} web contents, ${entry.renderers.length} tab renderers`);
    return entry;
}

export function osRssMiB(pid) {
    try {
        const kb = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim());
        return Number.isFinite(kb) ? kb / 1024 : null;
    } catch {
        return null;
    }
}

export function settle(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

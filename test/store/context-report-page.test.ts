import { expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTEXT_PAGE_MAX_BYTES, CONTEXT_PAGE_MAX_ITEMS, CONTEXT_PAGE_MAX_WIRE_BYTES, CONTEXT_PAGE_WIRE_RESERVE_BYTES, pageContext, summarizeContext, type ContextPageCursor, type ContextPagePart } from "../../src/core-extensions/context/context-data.ts";
import { contextCategories } from "../../src/core-extensions/context/context-report.ts";
import type { ContextMeasurement, ContextProjectionComponent } from "../../src/engine/context-measurement.ts";
import { contextReport } from "../../src/host/context-report.ts";
import { SessionStore } from "../../src/store/session-store.ts";

test("@core context pages and summaries use the reopened live measurement", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-context-page-"));
    try {
        const path = join(directory, "session.jsonl");
        const store = await SessionStore.create(path, { sessionId: "context-page", cwd: directory });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "ahoy" }] });
        const components: ContextProjectionComponent[] = [
            {
                kind: "prompt_contribution", id: "core.project-instructions", owner: "core",
                source: "contextual", displayName: "instructions", count: 10, estimatedTokens: 400,
                parts: Array.from({ length: 85 }, (_, index) => ({
                    id: index === 1 ? "agent:crew" : `/crew/${index}`, displayName: `crew ${index}`, scope: "project" as const,
                    bytes: index, estimatedTokens: index, ...(index % 2 === 0 ? { imported: true as const } : {}),
                })),
            },
            { kind: "prompt_contribution", id: "core.memory", owner: "core", source: "contextual", displayName: "memory", count: 1, estimatedTokens: 50 },
            { kind: "prompt_contribution", id: "host.skills", owner: "host", source: "contextual", displayName: "skills", count: 30, estimatedTokens: 60 },
            { kind: "tool_schema", id: "tool:read", owner: "engine", source: "tool", displayName: "read", count: 1, estimatedTokens: 12 },
            { kind: "tool_schema", id: "tool:ext", owner: "extension", source: "tool", displayName: "ext", count: 1, estimatedTokens: 13 },
            { kind: "prompt_contribution", id: "core.subagents", owner: "core", source: "contextual", displayName: "agents", count: 1, estimatedTokens: 14 },
            ...Array.from({ length: 650 }, (_, index): ContextProjectionComponent => ({
                kind: "message", id: `message:${index}`, owner: "session", source: "tool",
                displayName: index === 4 ? "🦜\\\"".repeat(12000) : `message ${index}`,
                count: 1, estimatedTokens: index % 2 === 0 ? 4096 : 4095,
            })),
        ];
        const tokens = components.reduce((sum, component) => sum + component.estimatedTokens, 0);
        const measurement: ContextMeasurement = { tokens, estimated: true, projection: { estimatedTokens: tokens, components } };
        await store.appendContextMeasurement(measurement);
        const reopened = await SessionStore.open(path);
        const live = reopened.latestContextMeasurement()!;
        expect(live.projection?.components.length).toBe(656);
        const expected = contextCategories({ availability: "available", projection: live.projection });
        const summary = summarizeContext(live);
        expect(summary).toEqual([
            { label: "Instructions", tokens: 450, count: 2 },
            { label: "Skills", tokens: 60, count: 1 },
            { label: "System tools", tokens: 12, count: 1 },
            { label: "Messages", tokens: 2_662_075, count: 650 },
            { label: "System prompt", tokens: 14, count: 1 },
            { label: "Extension tools", tokens: 13, count: 1 },
        ]);
        expect<readonly { label: string; tokens: number; count: number }[]>(summary).toEqual(expected.map(({ label, tokens, components: entries }) => ({ label, tokens, count: entries.length })) );
        const inventory = {
            extensionTools: [{ name: "arc_task_list", description: "List tasks", owner: "extension" }, { name: "skill_script", owner: "extension" }],
            customAgents: [{ name: "explorer", description: "Read-only investigation" }],
        };
        const parts: ContextPagePart[] = ["Instructions", "Skills", "System tools", "Messages", "System prompt", "Extension tools", "Custom agents", "extension-tool-inventory", "custom-agent-inventory", "instruction-files", "large-reads"];
        for (const part of parts) {
            let cursor: ContextPageCursor | undefined;
            const items = [];
            do {
                const page = pageContext(live, part, cursor, inventory);
                expect(page.items.length).toBeLessThanOrEqual(CONTEXT_PAGE_MAX_ITEMS);
                expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(CONTEXT_PAGE_MAX_BYTES);
                expect(Buffer.byteLength(JSON.stringify(page)) + CONTEXT_PAGE_WIRE_RESERVE_BYTES).toBeLessThanOrEqual(CONTEXT_PAGE_MAX_WIRE_BYTES);
                if (page.next !== undefined) {
                    expect(page.items.length).toBeGreaterThan(0);
                    expect(page.next).not.toEqual(cursor);
                }
                items.push(...page.items);
                cursor = page.next;
            } while (cursor !== undefined);
            if (part === "Messages") {
                expect(items.length).toBe(650);
                expect(items[4]?.truncated).toBe(true);
            } else if (part === "large-reads") {
                expect(items.length).toBe(325);
                expect(items.every((item) => item.estimatedTokens >= 4096)).toBe(true);
            } else if (part === "extension-tool-inventory") {
                expect(items.map((item) => item.name)).toEqual(["arc_task_list", "skill_script"]);
                expect(items.every((item) => item.estimatedTokens === 0)).toBe(true);
            } else if (part === "custom-agent-inventory") {
                expect(items).toHaveLength(1);
                expect(items[0]).toMatchObject({ name: "explorer", description: "Read-only investigation" });
            } else if (part === "instruction-files") {
                expect(items.length).toBe(85);
                expect(items[0]).toEqual({ name: "crew 0", id: "/crew/0", path: "/crew/0", scope: "project", bytes: 0, estimatedTokens: 0, imported: true });
                expect(items[1]?.id).toBe("agent:crew");
                expect(items[1]?.path).toBeUndefined();
            } else {
                expect(items.length).toBe(expected.find((entry) => entry.label === part)?.components.length ?? 0);
            }
        }

        const source = { measurement: live, sequence: 7 };
        const report = await contextReport({ type: "get_context_report", agent_id: "crow", part: "summary" }, source);
        if (report.type !== "context_report" || report.part !== "summary") throw new Error("Missing summary");
        expect(report.categories).toEqual(summary);
        const hiddenPath = `${path}.hidden`;
        renameSync(path, hiddenPath);
        const first = await contextReport({ type: "get_context_report", agent_id: "crow", part: "Messages", snapshot: report.snapshot }, source);
        if (first.type !== "context_report" || first.part === "summary" || first.next === undefined) throw new Error("Missing first page");
        const second = await contextReport({ type: "get_context_report", agent_id: "crow", part: "Messages", snapshot: report.snapshot, cursor: first.next }, source);
        expect(second.type).toBe("context_report");
        renameSync(hiddenPath, path);
        await reopened.appendContextMeasurement(live);
        const changed = reopened.latestContextMeasurement();
        if (changed === undefined) throw new Error("Missing updated measurement");
        expect(await contextReport({ type: "get_context_report", agent_id: "crow", part: "Messages", snapshot: report.snapshot, cursor: first.next }, { measurement: changed, sequence: 8 })).toEqual({ type: "context_report_failed", reason: "stale" });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core inventory pages stop at the item cap", () => {
    const measurement = { tokens: 0 } as ContextMeasurement;
    const extensionTools = Array.from({ length: CONTEXT_PAGE_MAX_ITEMS + 5 }, (_, index) => ({ name: `tool ${index}`, owner: "extension" }));
    const first = pageContext(measurement, "extension-tool-inventory", undefined, { extensionTools });
    expect(first.items).toHaveLength(CONTEXT_PAGE_MAX_ITEMS);
    expect(first.next).toBeDefined();
    const second = pageContext(measurement, "extension-tool-inventory", first.next, { extensionTools });
    expect(second.items).toHaveLength(5);
    expect(second.next).toBeUndefined();
    expect(second.items.at(-1)?.name).toBe("tool 44");
});

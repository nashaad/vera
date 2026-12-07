import { describe, expect, test } from "bun:test";
import type { ContextMeasurement } from "../engine/context-measurement.ts";
import { contextReport, parseContextReportRequest } from "./context-report.ts";
import { parseHostRequest } from "./protocol.ts";
import { sessionTarget } from "./pool/routing.ts";

describe("context report wire", () => {
    test("validates request and routes to the session", () => {
        const request = parseHostRequest(JSON.stringify({ type: "get_context_report", agent_id: "crow", part: "Messages", snapshot: "snapshot", cursor: { component: 0, part: 1 } }));
        expect(request?.type).toBe("get_context_report");
        expect(request && sessionTarget(request)).toBe("crow");
        expect(parseContextReportRequest({ type: "get_context_report", agent_id: "crow.session:1", part: "summary" })?.agent_id).toBe("crow.session:1");
        expect(parseContextReportRequest({ type: "get_context_report", agent_id: "crow", part: "Messages", snapshot: "x", cursor: { component: -1, part: 0 } })).toBeUndefined();
        expect(parseContextReportRequest({ type: "get_context_report", agent_id: "crow", part: "Messages", snapshot: "x".repeat(129) })).toBeUndefined();
    });
    test("names a live snapshot and rejects later sequences", async () => {
        const measurement = { tokens: 0 } as ContextMeasurement;
        const source = { measurement, sequence: 4 };
        const summary = await contextReport({ type: "get_context_report", agent_id: "crow", part: "summary" }, source);
        expect(summary.type).toBe("context_report");
        if (summary.type !== "context_report" || summary.part !== "summary") throw new Error("missing summary");
        expect(summary.projection_available).toBe(false);
        const empty = await contextReport({ type: "get_context_report", agent_id: "crow", part: "summary" }, {
            measurement: { tokens: 0, projection: { components: [] } } as unknown as ContextMeasurement, sequence: 4,
        });
        expect(empty).toMatchObject({ type: "context_report", projection_available: true, categories: [] });
        const request = { type: "get_context_report" as const, agent_id: "crow", part: "Messages" as const, snapshot: summary.snapshot };
        expect(await contextReport(request, { measurement, sequence: 5 })).toEqual({ type: "context_report_failed", reason: "stale" });
        expect(await contextReport(request, undefined)).toEqual({ type: "context_report_failed", reason: "unavailable" });
        expect(Buffer.byteLength(JSON.stringify(await contextReport(request, source)), "utf8")).toBeLessThanOrEqual(32768);
    });
    test("summarizes and pages the session inventories", async () => {
        const source = {
            measurement: { tokens: 0 } as ContextMeasurement, sequence: 4,
            inventory: () => ({
                extensionTools: [{ name: "arc_task_list", description: "List tasks", owner: "extension" }],
                customAgents: [{ name: "explorer", description: "Read-only investigation" }],
            }),
        };
        const summary = await contextReport({ type: "get_context_report", agent_id: "crow", part: "summary" }, source);
        if (summary.type !== "context_report" || summary.part !== "summary") throw new Error("missing summary");
        expect(summary.inventory).toEqual({ extension_tools: 1, custom_agents: 1 });
        const page = await contextReport({ type: "get_context_report", agent_id: "crow", part: "custom-agent-inventory", snapshot: summary.snapshot }, source);
        expect(page).toMatchObject({ type: "context_report", part: "custom-agent-inventory", items: [{ name: "explorer", description: "Read-only investigation", estimatedTokens: 0 }] });
        expect(await contextReport({ type: "get_context_report", agent_id: "crow", part: "extension-tool-inventory", snapshot: summary.snapshot }, { measurement: source.measurement, sequence: 4 })).toEqual({ type: "context_report_failed", reason: "unavailable" });
    });
});

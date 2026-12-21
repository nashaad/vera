import { expect, test } from "bun:test";

import { requestContextReport } from "../../clients/desktop/src/context-report.ts";
import type { ContextToolItem } from "../../src/core-extensions/context/context-data.ts";
import { estimateToolTokens } from "../../src/engine/context-measurement.ts";
import { HOST_CAPABILITY_AGENT_CONTEXT_REPORT } from "../../src/host/capabilities.ts";
import { contextReport, parseContextReportRequest, type ContextReportSource } from "../../src/host/context-report.ts";
import { PROBE_TOOLS, toolOfferSession, type ToolOfferSession } from "../support/tool-offer-session.ts";

const OWNERS = new Map(PROBE_TOOLS.map((tool) => [
    tool.definition.name,
    tool.definition.name.startsWith("mcp_") ? "vera.mcp" : "vera.arc",
]));

test("the report's offered tools are the ones the model is sent", async () => {
    const session = await toolOfferSession({ extensionToolOwners: OWNERS });
    try {
        for (const agent of [undefined, "reader", "probe"]) {
            const sent = await session.offered(agent);
            const listed = await toolsOf(session);
            const always = listed.filter((tool) => tool.state === "always");
            expect(always.map((tool) => tool.name).sort()).toEqual(sent.map((tool) => tool.name).sort());
            for (const tool of sent) {
                expect(always.find((item) => item.name === tool.name)!.estimatedTokens).toBe(estimateToolTokens(tool));
            }
        }
    } finally {
        await session.close();
    }
});

test("the summary totals each group and says where its tools start", async () => {
    const session = await toolOfferSession({ extensionToolOwners: OWNERS });
    try {
        await session.offered();
        const tools = await toolsOf(session);
        const summary = await contextReport({ type: "get_context_report", agent_id: "tool-offer", part: "summary" }, session.agent.contextReportSource);
        if (summary.type !== "context_report" || summary.part !== "summary") throw new Error("no summary");
        const groups = summary.inventory!.tool_groups!;

        for (const group of groups) {
            const page = await contextReport({
                type: "get_context_report", agent_id: "tool-offer", part: "tool-inventory",
                snapshot: summary.snapshot, cursor: { component: group.start, part: 0 },
            }, session.agent.contextReportSource);
            if (page.type !== "context_report" || page.part === "summary") throw new Error("no page");
            expect(page.items[0]!.group).toBe(group.key);
            const members = tools.filter((tool) => tool.group === group.key && tool.groupKind === group.kind);
            expect(group.always).toBe(members.filter((tool) => tool.state === "always").length);
            expect(group.always + group.off.reduce((total, off) => total + off.count, 0)).toBe(members.length);
        }
        const offered = groups.filter((group) => group.always > 0).map((group) => group.estimatedTokens);
        expect(offered).toEqual([...offered].sort((left, right) => right - left));
        expect(groups.findLastIndex((group) => group.always > 0)).toBe(offered.length - 1);
        expect(groups.find((group) => group.key === "files_shell")).toMatchObject({
            name: "Files and shell", off: [{ reason: "denied_by_rule", count: 1 }],
        });
        expect(groups.find((group) => group.key === "vera.arc")!.name).toBe("Arc");
    } finally {
        await session.close();
    }
});

test("the summary stays in bounds, counts the groups it leaves out, and decodes without groups", async () => {
    const tools: ContextToolItem[] = Array.from({ length: 500 }, (_, index) => ({
        name: `tool_${index}`, estimatedTokens: 1, group: `server-${index}-${"x".repeat(600)}`,
        groupName: "y".repeat(600), groupKind: "mcp", state: "always",
    }));
    const source: ContextReportSource = { measurement: { tokens: 0 } as never, sequence: 1, inventory: () => ({ tools }) };
    const reply = await contextReport({ type: "get_context_report", agent_id: "crow", part: "summary" }, source);
    if (reply.type !== "context_report" || reply.part !== "summary") throw new Error("no summary");
    const shown = reply.inventory!.tool_groups!.length;
    expect(shown).toBeGreaterThan(0);
    expect(shown + reply.inventory!.tool_groups_omitted!).toBe(500);
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(32768);

    const decoded = (response: unknown) => requestContextReport(async (message) =>
        (message as { type: string }).type === "host_identity"
            ? { type: "host_identity", capabilities: [HOST_CAPABILITY_AGENT_CONTEXT_REPORT] }
            : response, "crow", { part: "summary" });
    expect((await decoded(reply)).ok).toBe(true);
    expect((await decoded({ ...reply, inventory: { extension_tools: 2 } })).ok).toBe(true);
    const broken = { ...reply.inventory!.tool_groups![0]!, off: [{ reason: "unknown", count: 1 }] };
    expect((await decoded({ ...reply, inventory: { tool_groups: [broken] } })).ok).toBe(false);
});

test("tools are grouped by core group, extension and MCP server, with why each is off", async () => {
    const session = await toolOfferSession({ extensionToolOwners: OWNERS });
    try {
        await session.offered();
        const byName = new Map((await toolsOf(session)).map((tool) => [tool.name, tool]));

        expect(byName.get("read")).toMatchObject({ group: "files_shell", groupName: "Files and shell", groupKind: "core", state: "always" });
        expect(byName.get("process")).toMatchObject({ group: "files_shell", groupKind: "core" });
        expect(byName.get("ask_user")).toMatchObject({ group: "ask_user", groupKind: "core" });
        expect(byName.get("arc_probe")).toMatchObject({ group: "vera.arc", groupName: "Arc", groupKind: "extension" });
        expect(byName.get("mcp_linear_search")).toMatchObject({ group: "linear", groupKind: "mcp" });
        expect(byName.get("mcp_resource")).toMatchObject({ group: "vera.mcp", groupKind: "extension" });
        expect(byName.get("grep")).toMatchObject({ state: "off", reason: "denied_by_rule" });
        expect(byName.get("off_probe")).toMatchObject({ state: "off", reason: "ships_off" });
        expect(byName.get("restricted_probe")).toMatchObject({ state: "off", reason: "agent_restriction", agents: ["probe"] });

        await session.offered("reader");
        const restricted = (await toolsOf(session)).find((tool) => tool.name === "write");
        expect(restricted).toMatchObject({ state: "off", reason: "not_in_agent_list", agents: ["reader"] });
    } finally {
        await session.close();
    }
});

test("each group's tools stay together across bounded pages the desktop accepts", async () => {
    const tools: ContextToolItem[] = Array.from({ length: 1000 }, (_, index) => ({
        name: `mcp_server_tool_${index}_${"x".repeat(200)}`,
        estimatedTokens: index,
        group: `server-${Math.floor(index / 100)}`,
        groupName: `server-${Math.floor(index / 100)}`,
        groupKind: "mcp",
        state: "off",
        reason: "agent_restriction",
        agents: Array.from({ length: 20 }, (_, agent) => `agent-${agent}`),
    }));
    const source: ContextReportSource = { measurement: { tokens: 0 } as never, sequence: 1, inventory: () => ({ tools }) };
    const exchange = async (message: unknown) => {
        const value = message as Record<string, unknown>;
        if (value.type === "host_identity") return { type: "host_identity", capabilities: [HOST_CAPABILITY_AGENT_CONTEXT_REPORT] };
        return contextReport(parseContextReportRequest(value)!, source);
    };

    const summary = await requestContextReport(exchange, "crow", { part: "summary" });
    if (!summary.ok || summary.part !== "summary") throw new Error("no summary");
    expect(summary.inventory?.tools).toBe(1000);

    const names: string[] = [];
    let cursor: { component: number; part: number } | undefined;
    do {
        const page = await requestContextReport(exchange, "crow", {
            part: "tool-inventory", snapshot: summary.snapshot, ...(cursor === undefined ? {} : { cursor }),
        });
        if (!page.ok || page.part === "summary") throw new Error("page refused");
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(32768);
        expect(page.items[0]!.agents).toHaveLength(8);
        expect(page.items[0]!.truncated).toBe(true);
        names.push(...page.items.map((item) => item.name));
        cursor = page.next;
    } while (cursor !== undefined);
    expect(names).toEqual(tools.map((tool) => tool.name));
});

async function toolsOf(session: ToolOfferSession): Promise<readonly ContextToolItem[]> {
    return (await session.agent.contextReportSource!.inventory!())!.tools!;
}

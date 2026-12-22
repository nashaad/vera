import { expect, test } from "bun:test";
import { pushedStateKey } from "../../src/host/agent-registry/pushed-state.ts";
import { probeTool, PROBE_TOOLS, toolOfferSession } from "../support/tool-offer-session.ts";
import { policyFromHome } from "../support/tool-loading-policy.ts";

const MCP_WEB_SEARCH = probeTool("mcp_web_search", { permissionOperation: "mcp.web", extensionId: "vera.mcp" });

async function offeredNames(toolLoading: unknown, extensionTools = [...PROBE_TOOLS, MCP_WEB_SEARCH]): Promise<string[]> {
    const policy = await policyFromHome(toolLoading);
    const session = await toolOfferSession({
        extensionTools,
        readConfiguredTurnPolicy: () => policy,
    });
    try {
        return (await session.offered()).map((tool) => tool.name).sort();
    } finally {
        await session.close();
    }
}

test("@core no setting offers the built-in web and bash tools", async () => {
    const names = await offeredNames(undefined);
    expect(names).toEqual(expect.arrayContaining(["bash", "web_fetch", "web_download"]));
});

test("@core a built-in group set to off removes every tool in it", async () => {
    const names = await offeredNames({ groups: { web: "off" } });
    expect(names).not.toContain("web_fetch");
    expect(names).not.toContain("web_download");
    expect(names).toContain("bash");
});

test("@core a single built-in tool set to off is removed and its group stays", async () => {
    const names = await offeredNames({ tools: { bash: "off" } });
    expect(names).not.toContain("bash");
    expect(names).toContain("web_fetch");
});

test("@core a tool's own always keeps it on inside a group that is off", async () => {
    const names = await offeredNames({ groups: { web: "off" }, tools: { web_fetch: "always" } });
    expect(names).toContain("web_fetch");
    expect(names).not.toContain("web_download");
});

test("@core an extension group set to off removes its tools", async () => {
    const names = await offeredNames({ groups: { "vera.arc": "off" } });
    expect(names).not.toContain("arc_probe");
    expect(names).not.toContain("off_probe");
    expect(names).toContain("mcp_linear_search");
});

test("@core an MCP server group is keyed mcp:<server> and leaves other servers alone", async () => {
    const names = await offeredNames({ groups: { "mcp:linear": "off" } });
    expect(names).not.toContain("mcp_linear_search");
    expect(names).toContain("mcp_resource");
    expect(names).toContain("mcp_web_search");
});

test("@core a group named after an MCP server does not touch the web group", async () => {
    const names = await offeredNames({ groups: { web: "off" } });
    expect(names).toContain("mcp_web_search");
});

test("@core an unknown key is kept and does nothing", async () => {
    const baseline = await offeredNames(undefined);
    const names = await offeredNames({ groups: { "no-such-group": "off" }, tools: { no_such_tool: "off" } });
    expect(names).toEqual(baseline);
});

test("@core a changed tool_loading setting changes the state pushed to live workers", async () => {
    let policy = await policyFromHome({ groups: { web: "off" } });
    const session = await toolOfferSession({ readConfiguredTurnPolicy: () => policy });
    try {
        const entry = session.registry.agents.get("tool-offer")!;
        const before = pushedStateKey(session.registry, entry);
        policy = await policyFromHome({ groups: { web: "always" } });
        expect(pushedStateKey(session.registry, entry)).not.toBe(before);
    } finally {
        await session.close();
    }
});

test("@core an open session keeps the offer it started with when the setting changes", async () => {
    let policy = await policyFromHome({ groups: { web: "off" } });
    const session = await toolOfferSession({ readConfiguredTurnPolicy: () => policy });
    try {
        const names = async () => (await session.offered()).map((tool) => tool.name).sort();
        const first = await names();
        policy = await policyFromHome({ groups: { web: "always" } });
        const second = await names();
        expect(second).toEqual(first);
        expect(second).not.toContain("web_fetch");
    } finally {
        await session.close();
    }
});

import { expect, test } from "bun:test";

import { pluginContentsLine } from "../../src/plugins/components.ts";

const NOTHING = { skills: [], agents: [], mcp_servers: [], host_extension: null, desktop_extension: null };

test("@core a plugin's contents read as plain counts of what it holds", () => {
    expect(pluginContentsLine({ ...NOTHING, skills: ["a", "b"], agents: ["c"] })).toBe("2 skills, 1 agent");
    expect(pluginContentsLine({ ...NOTHING, mcp_servers: ["linear"] })).toBe("1 connection");
    expect(pluginContentsLine(NOTHING)).toBe("");
});

import { parseMcpConfig } from "../../../extensions/mcp/config.ts";
import type { VeraConfig } from "../../config.ts";
import { mcpExtensionSettings } from "../../extensions/host-set.ts";
import type { PluginSnapshot } from "../../plugins/catalog.ts";

// A config the MCP extension refuses starts no server, so it names none.
export function configuredMcpServerNames(config: VeraConfig, plugins: PluginSnapshot): readonly string[] {
    try {
        return parseMcpConfig(mcpExtensionSettings(config, plugins)).map((server) => server.name);
    } catch {
        return [];
    }
}

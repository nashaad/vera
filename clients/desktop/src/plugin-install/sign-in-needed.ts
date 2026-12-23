import { listPlugins, showPlugin } from "../../../../src/plugins/manager.ts";
import { selectedVeraHome } from "../../../../src/profile-paths.ts";
import { mcpTokenStoreDirectory, TokenStore } from "../../../../extensions/mcp/tokens.ts";
import { storedSignIn } from "../mcp-login/stored-sign-in.ts";

// A package that cannot be read offers no sign-in; the rest of its state still shows.
export function signInServers(name: string): string[] {
    try {
        return showPlugin(name).mcp.servers
            .filter((server) => server.transport === "http" && server.config.auth === "oauth")
            .map((server) => server.name);
    } catch {
        return [];
    }
}

// Reads the stored tokens only: no server is contacted. Every installed plugin is read in this one process.
export function pluginsNeedingSignIn(now: number = Date.now()): string[] {
    const tokens = new TokenStore(mcpTokenStoreDirectory(selectedVeraHome()));
    return listPlugins().plugins
        .filter((entry) => entry.record.enabled)
        .filter((entry) => signInServers(entry.record.name).some((server) => !storedSignIn(tokens.read(server), now).signedIn))
        .map((entry) => entry.record.name);
}

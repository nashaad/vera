import type { DesktopBridge } from "../protocol/bridge.ts";

// Says where to sign in when one of a plugin's servers has no stored sign-in.
export async function signInHint(bridge: DesktopBridge, plugin: string, servers: readonly string[]): Promise<string> {
    const logins = await Promise.all(servers.map((server) => bridge.readMcpLogin(server).catch(() => undefined)));
    return logins.every((login) => login?.signedIn === true) ? "" : ` Open ${plugin} in Yours to sign in.`;
}

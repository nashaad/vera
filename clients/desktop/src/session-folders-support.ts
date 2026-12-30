import { HOST_CAPABILITY_SESSION_FOLDERS } from "../../../src/host/capabilities.ts";
import type { Exchange } from "./message-sessions.ts";

export async function sessionFoldersSupported(exchange: Exchange): Promise<boolean> {
    try {
        const identity = await exchange({ type: "host_identity" }) as { readonly capabilities?: unknown } | null;
        return Array.isArray(identity?.capabilities) && identity.capabilities.includes(HOST_CAPABILITY_SESSION_FOLDERS);
    } catch {
        return false;
    }
}

import type { VeraExtensionApi } from "../../sdk/extensions.ts";
import { agentNameKey, mintAgentName } from "./names.ts";

export function activate(vera: VeraExtensionApi): void {
    vera.sessions.registerIdentity({
        mint({ taken, sessionId }) {
            const name = mintAgentName(taken, undefined, sessionId);
            return {
                name,
                key: agentNameKey(name)!,
            };
        },
        keyOf: agentNameKey,
    });
}

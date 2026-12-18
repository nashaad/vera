import type { VeraExtensionApi } from "../../sdk/extensions.ts";
import { agentNameKey, mintAgentName, mintAgentNickname } from "./names.ts";

export function activate(vera: VeraExtensionApi): void {
    vera.sessions.registerIdentity({
        mint({ taken }) {
            const name = mintAgentName(taken);
            return {
                name,
                key: agentNameKey(name)!,
            };
        },
        nickname: () => mintAgentNickname(),
        keyOf: agentNameKey,
    });
}

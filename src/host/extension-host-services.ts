import type { ExtensionHostServices } from "../extensions/host-services.ts";
import { findShowTarget } from "../help/show-targets.ts";
import type { AgentRegistry } from "./agent-registry.ts";
import type { SessionShowHub } from "./session-show.ts";

export interface ExtensionHostServiceOptions {
    readonly registry: AgentRegistry;
    readonly showHub: SessionShowHub;
    readonly pageServerUrl?: () => string | undefined;
}

export function createExtensionHostServices(
    options: ExtensionHostServiceOptions,
): ExtensionHostServices {
    return {
        pageServerUrl() {
            return options.pageServerUrl?.();
        },
        setSessionTitle(sessionId, title) {
            return options.registry.setTitleIfUnnamed(sessionId, title);
        },
        async showInSession(sessionId, target) {
            const found = findShowTarget(target);
            if (found === undefined) throw new Error("Unknown screen");
            return options.showHub.show(sessionId, found);
        },
        investigate(call, signal) {
            return options.registry.investigateSession(
                call.sessionId,
                { question: call.question, timeoutMs: call.timeoutMs },
                signal,
            );
        },
        sendToSession(extensionId, sessionId, text, atNextStep) {
            return options.registry.sendExtensionMessage(extensionId, sessionId, text, atNextStep);
        },
        askSession(call, signal) {
            return options.registry.askSession(
                call.sessionId,
                {
                    question: call.question,
                    ...(call.maxTokens === undefined
                        ? {}
                        : { maxTokens: call.maxTokens }),
                },
                signal,
            );
        },
    };
}

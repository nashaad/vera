import type { VeraExtensionApi } from "../../src/sdk/extensions.ts";
import type { PreTurnHook } from "../../src/sdk/hooks.ts";
import { openProjects, type ProjectsRuntime } from "./runtime.ts";
import { PROJECT_REQUESTS } from "./request-names.ts";
import { COORDINATOR_AGENT, THREAD_AGENT } from "./agents.ts";

export type { ProjectsRequestName } from "./request-names.ts";

// Every turn in a thread reopens it, whether a person sent the message or the coordinator
// called message_thread. Other sessions have no project, so the store answers no at once.
export function reopenOnTurnStart(projects: ProjectsRuntime): PreTurnHook {
    return (payload) => {
        if (payload.sessionId !== undefined) projects.reopenThreadForSession(payload.sessionId);
        return { power: "observe" };
    };
}

export function activate(vera: VeraExtensionApi): void {
    const projects = openProjects(vera.storage.profile);
    projects.start();
    for (const name of PROJECT_REQUESTS) {
        vera.requests.handle(name, (payload) => projects.handle(name, payload));
    }
    vera.agents.register(COORDINATOR_AGENT);
    vera.agents.register(THREAD_AGENT);
    vera.hooks.registerPreTurn(reopenOnTurnStart(projects));
    vera.onDispose(() => projects.dispose());
}

import type { VeraExtensionApi } from "../../src/sdk/extensions.ts";
import { openProjects } from "./runtime.ts";
import { PROJECT_REQUESTS } from "./request-names.ts";
import { COORDINATOR_AGENT, THREAD_AGENT } from "./agents.ts";

export type { ProjectsRequestName } from "./request-names.ts";

export function activate(vera: VeraExtensionApi): void {
    const projects = openProjects(vera.storage.profile);
    for (const name of PROJECT_REQUESTS) {
        vera.requests.handle(name, (payload) => projects.handle(name, payload));
    }
    vera.agents.register(COORDINATOR_AGENT);
    vera.agents.register(THREAD_AGENT);
    vera.onDispose(() => projects.dispose());
}

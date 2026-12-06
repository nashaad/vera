import type { VeraExtensionApi } from "../../src/sdk/extensions.ts";
import { openProjects } from "./runtime.ts";
import { PROJECT_REQUESTS } from "./request-names.ts";

export type { ProjectsRequestName } from "./request-names.ts";

export function activate(vera: VeraExtensionApi): void {
    const projects = openProjects(vera.storage.profile);
    for (const name of PROJECT_REQUESTS) {
        vera.requests.handle(name, (payload, context) => projects.handle(name, payload, context));
    }
    vera.onDispose(() => projects.dispose());
}

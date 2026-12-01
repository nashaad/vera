import type { ProjectInput, ProjectListOptions, TaskInput } from "../../../../../packages/arc/src/types.ts";
import type { DesktopArcResult } from "../../protocol/bridge.ts";

export interface ArcTaskCreateSource {
    createTask(input: TaskInput): Promise<DesktopArcResult<"create_task">>;
    listProjects(options: ProjectListOptions): Promise<DesktopArcResult<"list_projects">>;
}

export interface ArcProjectCreateSource {
    createProject(input: ProjectInput): Promise<DesktopArcResult<"create_project">>;
}

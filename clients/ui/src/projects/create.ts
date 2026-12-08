import { MAX_ASK_BYTES, MAX_PROJECTS, MAX_TITLE_BYTES } from "../../../../extensions/projects/limits.ts";
import { rememberedNewChatFolder } from "../composer/newChatFolder.ts";
import { folderChoices, FOLDER_MENU_LIMIT } from "../composer/rules.ts";
import type { HomeRoute, RouterState } from "../pages/routes.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { MAX_FOLDER_CHECKS } from "../protocol/bridge.ts";
import { parseProjectCreate, type ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow } from "../protocol/sessions.ts";

const encoder = new TextEncoder();

export const EMPTY_TITLE_ERROR = "Enter a project title.";
export const TITLE_LIMIT_ERROR = `Project title must be ${MAX_TITLE_BYTES} bytes or less.`;
export const ASK_LIMIT_ERROR = `Project ask must be ${MAX_ASK_BYTES} bytes or less.`;
export const EMPTY_FOLDER_ERROR = "Choose a folder first.";
export const MISSING_FOLDER_ERROR = "Choose an existing folder.";
export const FOLDER_CHECK_ERROR = "Vera could not check the folder. Try again.";
export const PROJECT_CAP_ERROR = `You have reached the ${MAX_PROJECTS} project limit.`;
export const CREATE_FAILED_ERROR = "Vera could not create the project.";
export const INVALID_CREATE_REPLY_ERROR = "Vera could not read the created project.";
export const HOST_UNAVAILABLE_ERROR = "Vera is not connected to the host. Restart Vera and try again.";
const FOLDER_CHECK_TIMEOUT_MS = 10_000;

// The projects methods exist only when experimental.projects is on; callers pass no client otherwise.
export interface ProjectCreateClient {
    readonly projects: NonNullable<DesktopBridge["projects"]>;
    readonly startProjectCoordinator: NonNullable<DesktopBridge["startProjectCoordinator"]>;
    readonly existingFolders: DesktopBridge["existingFolders"];
}

// Undefined when experimental.projects is off, so the dialog cannot create or start a project.
export function projectCreateClientOf(bridge: DesktopBridge | undefined): ProjectCreateClient | undefined {
    if (bridge?.projects === undefined || bridge.startProjectCoordinator === undefined) return undefined;
    return { ...bridge, projects: bridge.projects, startProjectCoordinator: bridge.startProjectCoordinator };
}

export interface DefaultProjectFolderInput {
    readonly draftRoute: HomeRoute | undefined;
    readonly startFolder: string | undefined;
    readonly rows: readonly SessionRow[];
    readonly existing: ReadonlySet<string>;
}

export interface ProjectCreateFields {
    readonly title: string;
    readonly ask: string;
    readonly folder: string;
}

export interface CreatedProjectRef {
    readonly id: string;
    readonly title: string;
}

export type CreateAndStartOutcome =
    | {
        readonly ok: true;
        readonly project: ProjectSummary;
        readonly agentId: string;
        readonly workspace: string;
    }
    | {
        readonly ok: false;
        readonly stage: "busy" | "validate" | "folder" | "create" | "start";
        readonly message: string;
        readonly created?: CreatedProjectRef;
    };

export interface ProjectCreationRunnerOptions {
    readonly client: ProjectCreateClient | undefined;
    readonly onProjectsChanged?: () => void;
    readonly now?: () => number;
    readonly folderCheckTimeoutMs?: number;
}

export interface ProjectCreationRunner {
    readonly isBusy: () => boolean;
    readonly createdProject: () => CreatedProjectRef | undefined;
    submit(fields: ProjectCreateFields): Promise<CreateAndStartOutcome>;
}

export function utf8ByteLength(value: string): number {
    return encoder.encode(value).byteLength;
}

export function latestHomeRoute(router: RouterState): HomeRoute | undefined {
    const start = Math.min(router.cursor, router.history.length - 1);
    for (let index = start; index >= 0; index -= 1) {
        const entry = router.history[index];
        if (entry?.kind === "home") return entry;
    }
    return undefined;
}

export function defaultProjectFolder({ draftRoute, startFolder, rows, existing }: DefaultProjectFolderInput): string {
    const remembered = rememberedNewChatFolder(draftRoute, startFolder);
    if (remembered !== undefined) return remembered;
    return folderChoices(rows, FOLDER_MENU_LIMIT, existing)[0]?.folder ?? "";
}

export function projectFolderCandidates(folder: string, remembered: string | undefined, rows: readonly SessionRow[]): string[] {
    const next: string[] = [];
    const add = (path: string | undefined): void => {
        if (path === undefined || path.length === 0 || next.includes(path)) return;
        if (next.length < MAX_FOLDER_CHECKS) next.push(path);
    };
    add(folder);
    add(remembered);
    for (const choice of folderChoices(rows, MAX_FOLDER_CHECKS)) add(choice.folder);
    return next;
}

export function fallbackProjectSessionRow(title: string, agentId: string, workspace: string): SessionRow {
    return {
        id: agentId,
        name: title,
        workspace,
        status: "idle",
        live: true,
        chat: false,
    };
}

export function problemAfterFolderEdit(
    createdProject: CreatedProjectRef | undefined,
    problem: string | undefined,
): string | undefined {
    return createdProject === undefined ? undefined : problem;
}

export function validateProjectFields(fields: ProjectCreateFields):
    | { readonly ok: true; readonly title: string; readonly ask: string; readonly folder: string }
    | { readonly ok: false; readonly message: string } {
    const title = fields.title.trim();
    if (title.length === 0) return { ok: false, message: EMPTY_TITLE_ERROR };
    if (utf8ByteLength(title) > MAX_TITLE_BYTES) return { ok: false, message: TITLE_LIMIT_ERROR };
    if (utf8ByteLength(fields.ask) > MAX_ASK_BYTES) return { ok: false, message: ASK_LIMIT_ERROR };
    if (fields.folder.trim().length === 0) return { ok: false, message: EMPTY_FOLDER_ERROR };
    return { ok: true, title, ask: fields.ask, folder: fields.folder };
}

export function mapCreateProjectError(reason: string): string {
    if (/project limit of \d+ reached/i.test(reason)) return PROJECT_CAP_ERROR;
    if (/title must be/i.test(reason)) return TITLE_LIMIT_ERROR;
    if (/ask exceeds/i.test(reason)) return ASK_LIMIT_ERROR;
    if (reason.trim() === "") return CREATE_FAILED_ERROR;
    return reason;
}

export function coordinatorStartErrorMessage(reason: string): string {
    const detail = reason.trim().replace(/\.+$/, "") || "The coordinator could not be started";
    return `The project was created, but its coordinator did not start: ${detail}.`;
}

type FolderCheck = "exists" | "missing" | "failed";

async function checkFolderExists(client: ProjectCreateClient, folder: string, timeoutMs: number): Promise<FolderCheck> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<FolderCheck>((resolve) => {
        timer = setTimeout(() => resolve("failed"), timeoutMs);
    });
    const answer = (async (): Promise<FolderCheck> => {
        const found = await client.existingFolders([folder]);
        return found.includes(folder) ? "exists" : "missing";
    })().catch((): FolderCheck => "failed");
    try {
        return await Promise.race([answer, deadline]);
    } finally {
        clearTimeout(timer);
    }
}

export function createProjectRunner({
    client,
    onProjectsChanged,
    now = Date.now,
    folderCheckTimeoutMs = FOLDER_CHECK_TIMEOUT_MS,
}: ProjectCreationRunnerOptions): ProjectCreationRunner {
    let busy = false;
    let created: CreatedProjectRef | undefined;

    return {
        isBusy: () => busy,
        createdProject: () => created,
        async submit(fields: ProjectCreateFields): Promise<CreateAndStartOutcome> {
            if (busy) return { ok: false, stage: "busy", message: "", ...(created === undefined ? {} : { created }) };
            if (client === undefined) {
                return { ok: false, stage: "create", message: HOST_UNAVAILABLE_ERROR, ...(created === undefined ? {} : { created }) };
            }
            busy = true;
            try {
                let target = created;
                let folder = fields.folder;
                if (target === undefined) {
                    const checked = validateProjectFields(fields);
                    if (!checked.ok) return { ok: false, stage: "validate", message: checked.message };
                    folder = checked.folder;
                    const folderCheck = await checkFolderExists(client, folder, folderCheckTimeoutMs);
                    if (folderCheck === "failed") {
                        return { ok: false, stage: "folder", message: FOLDER_CHECK_ERROR };
                    }
                    if (folderCheck === "missing") {
                        return { ok: false, stage: "validate", message: MISSING_FOLDER_ERROR };
                    }
                    let createResult;
                    try {
                        createResult = await client.projects(
                            "create",
                            checked.ask.length > 0 ? { title: checked.title, ask: checked.ask } : { title: checked.title },
                        );
                    } catch (error) {
                        const reason = error instanceof Error ? error.message : "";
                        return { ok: false, stage: "create", message: mapCreateProjectError(reason) };
                    }
                    if (!createResult.ok) {
                        return { ok: false, stage: "create", message: mapCreateProjectError(createResult.reason) };
                    }
                    const parsed = parseProjectCreate(createResult.value);
                    if (parsed === undefined) {
                        return { ok: false, stage: "create", message: INVALID_CREATE_REPLY_ERROR };
                    }
                    target = { id: parsed.id, title: checked.title };
                    created = target;
                } else {
                    if (folder.trim().length === 0) {
                        return { ok: false, stage: "validate", message: EMPTY_FOLDER_ERROR, created: target };
                    }
                    const folderCheck = await checkFolderExists(client, folder, folderCheckTimeoutMs);
                    if (folderCheck === "failed") {
                        return { ok: false, stage: "folder", message: FOLDER_CHECK_ERROR, created: target };
                    }
                    if (folderCheck === "missing") {
                        return { ok: false, stage: "validate", message: MISSING_FOLDER_ERROR, created: target };
                    }
                }

                let startResult;
                try {
                    startResult = await client.startProjectCoordinator(target.id, folder);
                } catch (error) {
                    onProjectsChanged?.();
                    const reason = error instanceof Error ? error.message : "";
                    return {
                        ok: false,
                        stage: "start",
                        message: coordinatorStartErrorMessage(reason),
                        created: target,
                    };
                }
                onProjectsChanged?.();
                if (!startResult.ok) {
                    return {
                        ok: false,
                        stage: "start",
                        message: coordinatorStartErrorMessage(startResult.reason),
                        created: target,
                    };
                }
                const at = now();
                return {
                    ok: true,
                    project: {
                        id: target.id,
                        title: target.title,
                        created_at: at,
                        updated_at: at,
                        session_count: 1,
                        coordinator_count: 1,
                        sessions: [{ id: startResult.agentId, role: "coordinator" }],
                    },
                    agentId: startResult.agentId,
                    workspace: startResult.workspace,
                };
            } finally {
                busy = false;
            }
        },
    };
}

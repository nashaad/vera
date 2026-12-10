import type { ProjectFileEntry, ProjectFileRoot } from "../protocol/projects.ts";
import type { ThreadGroupId } from "./thread-group-id.ts";

// One versioned shape crosses the panel boundary in each direction: the snapshot the main renderer
// sends down, and the commands the panel sends up. Both sides parse what they receive.
export const PROJECT_PANEL_PROTOCOL_VERSION = 1;

export const PROJECT_PANEL_MAX_ROWS = 200;
export const PROJECT_PANEL_MAX_TEXT = 100_000;

export type ProjectPanelId = "threads" | "context";

export interface ProjectPanelThreadRow {
    readonly id: string;
    readonly name: string;
    readonly summary: string;
    readonly group: ThreadGroupId;
    readonly updatedAt?: number;
    readonly unread: boolean;
    readonly resolved: boolean;
}

export interface ProjectPanelThreadGroup {
    readonly id: ThreadGroupId;
    readonly title: string;
    readonly threads: readonly ProjectPanelThreadRow[];
}

export interface ProjectPanelProject {
    readonly id: string;
    readonly title: string;
    readonly coordinatorId: string;
}

// The CSS custom properties and root attributes the main window has applied. Sending the resolved
// values keeps an imported theme exact without giving the panel its own theme store.
export interface ProjectPanelTheme {
    readonly attributes: Readonly<Record<string, string>>;
    readonly variables: Readonly<Record<string, string>>;
}

export interface ProjectPanelDescription {
    readonly text?: string;
    readonly version?: string;
    // The read failed, so there is no text to edit.
    readonly failure?: string;
    readonly saving: boolean;
    // The last save failed, or the description changed under the draft.
    readonly saveFailure?: string;
    // Counts settled save attempts. The panel closes its editor when this advances without a saveFailure.
    readonly saveToken: number;
}

export interface ProjectPanelFolders {
    readonly status: "idle" | "loading" | "ready" | "error";
    readonly folders: readonly string[];
    readonly reason?: string;
    readonly busy: boolean;
    readonly failure?: string;
    readonly removing?: string;
}

export interface ProjectPanelArtifactRow {
    readonly sessionId: string;
    readonly name: string;
    readonly title: string;
    readonly updatedAt: number;
}

export interface ProjectPanelArtifacts {
    readonly available: boolean;
    readonly rows: readonly ProjectPanelArtifactRow[];
    readonly failure?: string;
}

export interface ProjectPanelRoots {
    readonly rows: readonly ProjectFileRoot[];
    readonly loading: boolean;
    readonly failure?: string;
}

export interface ProjectPanelLocation {
    readonly root: ProjectFileRoot;
    readonly folder: string;
    readonly breadcrumb: readonly string[];
}

export interface ProjectPanelFiles {
    readonly rows: readonly ProjectFileEntry[];
    readonly page: number;
    readonly hasPreviousPage: boolean;
    readonly hasNextPage: boolean;
    readonly truncated: boolean;
    readonly loading: boolean;
    readonly failure?: string;
}

export interface ProjectPanelContext {
    readonly description: ProjectPanelDescription;
    readonly folders: ProjectPanelFolders;
    readonly artifacts: ProjectPanelArtifacts;
    readonly roots: ProjectPanelRoots;
    readonly location?: ProjectPanelLocation;
    readonly files: ProjectPanelFiles;
}

export interface ProjectPanelSnapshot {
    readonly version: typeof PROJECT_PANEL_PROTOCOL_VERSION;
    readonly project: ProjectPanelProject;
    readonly panel: ProjectPanelId;
    readonly theme: ProjectPanelTheme;
    readonly threads: readonly ProjectPanelThreadGroup[];
    readonly context: ProjectPanelContext;
}

// Coordinates are relative to the panel page. The main renderer offsets them by the view's bounds
// before it opens a menu, because the menu renders in the window, not in this view.
export interface ProjectPanelAnchor {
    readonly x: number;
    readonly y: number;
}

// The panel's own body for a command. Every sent command also names its project so a command from a
// panel that is still showing an old project can be ignored.
export type ProjectPanelCommandBody =
    | { readonly type: "selectPanel"; readonly panel: ProjectPanelId }
    | { readonly type: "openThread"; readonly threadId: string }
    | { readonly type: "threadMenu"; readonly threadId: string; readonly anchor: ProjectPanelAnchor }
    | { readonly type: "requestRenameProject" }
    | { readonly type: "saveDescription"; readonly text: string; readonly version: string }
    | { readonly type: "addFolder" }
    | { readonly type: "requestRemoveFolder"; readonly folder: string }
    | { readonly type: "confirmRemoveFolder"; readonly folder: string }
    | { readonly type: "cancelRemoveFolder" }
    | { readonly type: "revealFolder"; readonly folder: string }
    | { readonly type: "enterRoot"; readonly path: string }
    | { readonly type: "enterFolder"; readonly path: string }
    | { readonly type: "leaveFolder" }
    | { readonly type: "goBack" }
    | { readonly type: "loadFilePage"; readonly page: number }
    | { readonly type: "openFile"; readonly path: string }
    | { readonly type: "openArtifact"; readonly sessionId: string; readonly name: string };

export type ProjectPanelCommand = ProjectPanelCommandBody & { readonly projectId: string };

export interface ProjectPanelBounds {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

// The API the panel page preloads. The page never talks to the host or the desktop bridge.
export interface ProjectPanelBridge {
    onSnapshot(listener: (value: unknown) => void): () => void;
    ready(): void;
    send(command: ProjectPanelCommand): void;
}

// The reply to a panel host call. The main renderer learns whether the view exists so it can retry
// an open that arrived before the host was ready.
export interface ProjectPanelState {
    readonly open: boolean;
}

type Fields = Readonly<Record<string, unknown>>;

function fields(value: unknown): Fields | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Fields
        : undefined;
}

function text(value: unknown, limit = 4_096): string | undefined {
    return typeof value === "string" && value.length > 0 && value.length <= limit ? value : undefined;
}

function optionalText(value: unknown, limit = 4_096): string | undefined {
    if (value === undefined) return undefined;
    return typeof value === "string" && value.length <= limit ? value : undefined;
}

function finite(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function boolean(value: unknown): boolean | undefined {
    return typeof value === "boolean" ? value : undefined;
}

function threadGroupId(value: unknown): ThreadGroupId | undefined {
    return value === "working" || value === "waiting" || value === "review" || value === "idle" ? value : undefined;
}

function panelId(value: unknown): ProjectPanelId | undefined {
    return value === "threads" || value === "context" ? value : undefined;
}

function record(entries: [string, unknown][], values: (value: unknown) => string | undefined): Record<string, string> | undefined {
    const result: Record<string, string> = {};
    for (const [name, entry] of entries) {
        const value = values(entry);
        if (value === undefined) return undefined;
        result[name] = value;
    }
    return result;
}

const THEME_ATTRIBUTE = /^(?:data-[a-z-]+|color-scheme)$/;
const THEME_VARIABLE = /^--[a-z0-9-]+$/;
const THEME_LIMIT = 400;

function theme(value: unknown): ProjectPanelTheme | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const rawAttributes = fields(input.attributes);
    const rawVariables = fields(input.variables);
    if (rawAttributes === undefined || rawVariables === undefined) return undefined;
    const attributeEntries = Object.entries(rawAttributes);
    const variableEntries = Object.entries(rawVariables);
    if (attributeEntries.length > 32 || variableEntries.length > THEME_LIMIT) return undefined;
    if (attributeEntries.some(([name]) => !THEME_ATTRIBUTE.test(name))) return undefined;
    if (variableEntries.some(([name]) => !THEME_VARIABLE.test(name))) return undefined;
    const safe = (entry: unknown): string | undefined => {
        if (typeof entry !== "string" || entry.length > 500 || /[;{}]/.test(entry)) return undefined;
        return entry;
    };
    const attributes = record(attributeEntries, safe);
    const variables = record(variableEntries, safe);
    return attributes === undefined || variables === undefined ? undefined : { attributes, variables };
}

function threadRow(value: unknown): ProjectPanelThreadRow | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const id = text(input.id, 256);
    const name = text(input.name, 2_000);
    const summary = optionalText(input.summary, 8_000);
    const group = threadGroupId(input.group);
    const unread = boolean(input.unread);
    const resolved = boolean(input.resolved);
    const updatedAt = input.updatedAt === undefined ? undefined : finite(input.updatedAt);
    if (id === undefined || name === undefined || summary === undefined || group === undefined || unread === undefined) return undefined;
    if (resolved === undefined) return undefined;
    if (input.updatedAt !== undefined && updatedAt === undefined) return undefined;
    return updatedAt === undefined
        ? { id, name, summary, group, unread, resolved }
        : { id, name, summary, group, updatedAt, unread, resolved };
}

function threadGroup(value: unknown): ProjectPanelThreadGroup | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const id = threadGroupId(input.id);
    const title = text(input.title, 200);
    if (id === undefined || title === undefined || !Array.isArray(input.threads) || input.threads.length > PROJECT_PANEL_MAX_ROWS) return undefined;
    const threads: ProjectPanelThreadRow[] = [];
    for (const row of input.threads) {
        const parsed = threadRow(row);
        if (parsed === undefined) return undefined;
        threads.push(parsed);
    }
    return { id, title, threads };
}

function projectFileRoot(value: unknown): ProjectFileRoot | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const name = text(input.name, 1_024);
    const path = text(input.path, 4_096);
    const kind = input.kind === "folder" || input.kind === "files" ? input.kind : undefined;
    return name === undefined || path === undefined || kind === undefined ? undefined : { name, path, kind };
}

function projectFileEntry(value: unknown): ProjectFileEntry | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const name = text(input.name, 1_024);
    const size = finite(input.size);
    const modifiedAt = finite(input.modified_at);
    const kind = input.kind === "file" || input.kind === "folder" ? input.kind : undefined;
    return name === undefined || size === undefined || modifiedAt === undefined || kind === undefined
        ? undefined
        : { name, kind, size, modified_at: modifiedAt };
}

function description(value: unknown): ProjectPanelDescription | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const body = optionalText(input.text, PROJECT_PANEL_MAX_TEXT);
    const version = input.version === undefined ? undefined : text(input.version, 128);
    const failure = optionalText(input.failure, 2_000);
    const saveFailure = optionalText(input.saveFailure, 2_000);
    const saving = boolean(input.saving);
    const saveToken = finite(input.saveToken);
    if (saving === undefined || saveToken === undefined || !Number.isSafeInteger(saveToken)) return undefined;
    if (input.text !== undefined && body === undefined) return undefined;
    if (input.version !== undefined && version === undefined) return undefined;
    if (input.failure !== undefined && failure === undefined) return undefined;
    if (input.saveFailure !== undefined && saveFailure === undefined) return undefined;
    return {
        ...(body === undefined ? {} : { text: body }),
        ...(version === undefined ? {} : { version }),
        ...(failure === undefined ? {} : { failure }),
        saving,
        ...(saveFailure === undefined ? {} : { saveFailure }),
        saveToken,
    };
}

function folders(value: unknown): ProjectPanelFolders | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const status = input.status === "idle" || input.status === "loading" || input.status === "ready" || input.status === "error"
        ? input.status
        : undefined;
    const busy = boolean(input.busy);
    const reason = optionalText(input.reason, 2_000);
    const failure = optionalText(input.failure, 2_000);
    const removing = optionalText(input.removing, 4_096);
    if (status === undefined || busy === undefined || !Array.isArray(input.folders)) return undefined;
    if (input.folders.length > 64 || input.folders.some((folder) => text(folder, 4_096) === undefined)) return undefined;
    if (input.reason !== undefined && reason === undefined) return undefined;
    if (input.failure !== undefined && failure === undefined) return undefined;
    if (input.removing !== undefined && removing === undefined) return undefined;
    return {
        status,
        folders: input.folders as string[],
        busy,
        ...(reason === undefined ? {} : { reason }),
        ...(failure === undefined ? {} : { failure }),
        ...(removing === undefined ? {} : { removing }),
    };
}

function artifacts(value: unknown): ProjectPanelArtifacts | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const available = boolean(input.available);
    const failure = optionalText(input.failure, 2_000);
    if (available === undefined || !Array.isArray(input.rows) || input.rows.length > 100) return undefined;
    const rows: ProjectPanelArtifactRow[] = [];
    for (const row of input.rows) {
        const item = fields(row);
        if (item === undefined) return undefined;
        const sessionId = text(item.sessionId, 256);
        const name = text(item.name, 1_024);
        const title = text(item.title, 2_000);
        const updatedAt = finite(item.updatedAt);
        if (sessionId === undefined || name === undefined || title === undefined || updatedAt === undefined) return undefined;
        rows.push({ sessionId, name, title, updatedAt });
    }
    if (input.failure !== undefined && failure === undefined) return undefined;
    return { available, rows, ...(failure === undefined ? {} : { failure }) };
}

function roots(value: unknown): ProjectPanelRoots | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const loading = boolean(input.loading);
    const failure = optionalText(input.failure, 2_000);
    if (loading === undefined || !Array.isArray(input.rows) || input.rows.length > 64) return undefined;
    const rows: ProjectFileRoot[] = [];
    for (const row of input.rows) {
        const parsed = projectFileRoot(row);
        if (parsed === undefined) return undefined;
        rows.push(parsed);
    }
    if (input.failure !== undefined && failure === undefined) return undefined;
    return { rows, loading, ...(failure === undefined ? {} : { failure }) };
}

function location(value: unknown): ProjectPanelLocation | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const root = projectFileRoot(input.root);
    const folder = text(input.folder, 4_096);
    if (root === undefined || folder === undefined || !Array.isArray(input.breadcrumb) || input.breadcrumb.length > 64) return undefined;
    if (input.breadcrumb.some((part) => typeof part !== "string" || part.length > 1_024)) return undefined;
    return { root, folder, breadcrumb: input.breadcrumb as string[] };
}

function files(value: unknown): ProjectPanelFiles | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const page = input.page === undefined ? undefined : finite(input.page);
    const hasPreviousPage = boolean(input.hasPreviousPage);
    const hasNextPage = boolean(input.hasNextPage);
    const truncated = boolean(input.truncated);
    const loading = boolean(input.loading);
    const failure = optionalText(input.failure, 2_000);
    if (page === undefined || !Number.isSafeInteger(page) || hasPreviousPage === undefined || hasNextPage === undefined
        || truncated === undefined || loading === undefined || !Array.isArray(input.rows) || input.rows.length > PROJECT_PANEL_MAX_ROWS) return undefined;
    const rows: ProjectFileEntry[] = [];
    for (const row of input.rows) {
        const parsed = projectFileEntry(row);
        if (parsed === undefined) return undefined;
        rows.push(parsed);
    }
    if (input.failure !== undefined && failure === undefined) return undefined;
    return {
        rows,
        page,
        hasPreviousPage,
        hasNextPage,
        truncated,
        loading,
        ...(failure === undefined ? {} : { failure }),
    };
}

function context(value: unknown): ProjectPanelContext | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const parsedDescription = description(input.description);
    const parsedFolders = folders(input.folders);
    const parsedArtifacts = artifacts(input.artifacts);
    const parsedRoots = roots(input.roots);
    const parsedFiles = files(input.files);
    const parsedLocation = input.location === undefined ? undefined : location(input.location);
    if (parsedDescription === undefined || parsedFolders === undefined || parsedArtifacts === undefined
        || parsedRoots === undefined || parsedFiles === undefined) return undefined;
    if (input.location !== undefined && parsedLocation === undefined) return undefined;
    return {
        description: parsedDescription,
        folders: parsedFolders,
        artifacts: parsedArtifacts,
        roots: parsedRoots,
        files: parsedFiles,
        ...(parsedLocation === undefined ? {} : { location: parsedLocation }),
    };
}

export function parseProjectPanelSnapshot(value: unknown): ProjectPanelSnapshot | undefined {
    const input = fields(value);
    if (input === undefined || input.version !== PROJECT_PANEL_PROTOCOL_VERSION) return undefined;
    const panel = panelId(input.panel);
    const parsedTheme = theme(input.theme);
    const project = fields(input.project);
    if (panel === undefined || parsedTheme === undefined || project === undefined) return undefined;
    const projectId = text(project.id, 256);
    const title = text(project.title, 2_000);
    const coordinatorId = text(project.coordinatorId, 256);
    if (projectId === undefined || title === undefined || coordinatorId === undefined) return undefined;
    if (!Array.isArray(input.threads) || input.threads.length > 4) return undefined;
    const threads: ProjectPanelThreadGroup[] = [];
    for (const group of input.threads) {
        const parsed = threadGroup(group);
        if (parsed === undefined) return undefined;
        threads.push(parsed);
    }
    const parsedContext = context(input.context);
    if (parsedContext === undefined) return undefined;
    return {
        version: PROJECT_PANEL_PROTOCOL_VERSION,
        project: { id: projectId, title, coordinatorId },
        panel,
        theme: parsedTheme,
        threads,
        context: parsedContext,
    };
}

function anchor(value: unknown): ProjectPanelAnchor | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const x = finite(input.x);
    const y = finite(input.y);
    if (x === undefined || y === undefined || x > 10_000 || y > 10_000) return undefined;
    return { x, y };
}

export function parseProjectPanelCommand(value: unknown): ProjectPanelCommand | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const projectId = text(input.projectId, 256);
    if (projectId === undefined) return undefined;
    const command = parseProjectPanelCommandBody(input);
    return command === undefined ? undefined : { projectId, ...command };
}

function parseProjectPanelCommandBody(input: Fields): ProjectPanelCommandBody | undefined {
    switch (input.type) {
        case "selectPanel": {
            const panel = panelId(input.panel);
            return panel === undefined ? undefined : { type: "selectPanel", panel };
        }
        case "openThread": {
            const threadId = text(input.threadId, 256);
            return threadId === undefined ? undefined : { type: "openThread", threadId };
        }
        case "threadMenu": {
            const threadId = text(input.threadId, 256);
            const point = anchor(input.anchor);
            return threadId === undefined || point === undefined ? undefined : { type: "threadMenu", threadId, anchor: point };
        }
        case "requestRenameProject":
            return { type: "requestRenameProject" };
        case "saveDescription": {
            const body = optionalText(input.text, PROJECT_PANEL_MAX_TEXT);
            const version = text(input.version, 128);
            return body === undefined || version === undefined ? undefined : { type: "saveDescription", text: body, version };
        }
        case "addFolder":
            return { type: "addFolder" };
        case "requestRemoveFolder": {
            const folder = text(input.folder, 4_096);
            return folder === undefined ? undefined : { type: "requestRemoveFolder", folder };
        }
        case "confirmRemoveFolder": {
            const folder = text(input.folder, 4_096);
            return folder === undefined ? undefined : { type: "confirmRemoveFolder", folder };
        }
        case "cancelRemoveFolder":
            return { type: "cancelRemoveFolder" };
        case "revealFolder": {
            const folder = text(input.folder, 4_096);
            return folder === undefined ? undefined : { type: "revealFolder", folder };
        }
        case "enterRoot": {
            const path = text(input.path, 4_096);
            return path === undefined ? undefined : { type: "enterRoot", path };
        }
        case "enterFolder": {
            const path = text(input.path, 4_096);
            return path === undefined ? undefined : { type: "enterFolder", path };
        }
        case "leaveFolder":
            return { type: "leaveFolder" };
        case "goBack":
            return { type: "goBack" };
        case "loadFilePage": {
            const page = finite(input.page);
            return page === undefined || !Number.isSafeInteger(page) || page > 10_000 ? undefined : { type: "loadFilePage", page };
        }
        case "openFile": {
            const path = text(input.path, 4_096);
            return path === undefined ? undefined : { type: "openFile", path };
        }
        case "openArtifact": {
            const sessionId = text(input.sessionId, 256);
            const name = text(input.name, 1_024);
            return sessionId === undefined || name === undefined ? undefined : { type: "openArtifact", sessionId, name };
        }
        default:
            return undefined;
    }
}

export function parseProjectPanelBounds(value: unknown): ProjectPanelBounds | undefined {
    const input = fields(value);
    if (input === undefined) return undefined;
    const parts = [input.x, input.y, input.width, input.height];
    if (!parts.every((part) => typeof part === "number" && Number.isFinite(part) && part >= 0 && part <= 10_000)) return undefined;
    return { x: input.x as number, y: input.y as number, width: input.width as number, height: input.height as number };
}

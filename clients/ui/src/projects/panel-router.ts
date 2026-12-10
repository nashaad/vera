import type { ProjectPanelBounds, ProjectPanelCommand, ProjectPanelId } from "./panel-protocol.ts";

export interface ProjectPanelRouterActions {
    selectPanel(panel: ProjectPanelId): void;
    openThread(threadId: string): void;
    // The anchor is in the main renderer's window coordinates.
    threadMenu(threadId: string, anchor: { readonly x: number; readonly y: number }): void;
    requestRenameProject(): void;
    saveDescription(text: string, version: string): Promise<void>;
    addFolder(): void;
    requestRemoveFolder(folder: string): void;
    confirmRemoveFolder(folder: string): void;
    cancelRemoveFolder(): void;
    revealFolder(folder: string): void;
    enterRoot(path: string): void;
    enterFolder(path: string): void;
    leaveFolder(): void;
    goBack(): void;
    loadFilePage(page: number): void;
    openFile(path: string): void;
    openArtifact(sessionId: string, name: string): void;
}

export interface ProjectPanelRouterContext {
    readonly projectId: string;
    readonly bounds: ProjectPanelBounds;
    // The main window's zoom factor; panel page pixels are DIP, so they shrink as the window zooms.
    readonly zoom: number;
    readonly actions: ProjectPanelRouterActions;
}

// Maps one panel command to the action the main renderer already implements. Returns false when the
// command names a project the window has since left, so a late click cannot act on another project.
export function routeProjectPanelCommand(command: ProjectPanelCommand, context: ProjectPanelRouterContext): boolean {
    if (command.projectId !== context.projectId) return false;
    const actions = context.actions;
    switch (command.type) {
        case "selectPanel":
            actions.selectPanel(command.panel);
            break;
        case "openThread":
            actions.openThread(command.threadId);
            break;
        case "threadMenu":
            actions.threadMenu(command.threadId, toWindowAnchor(command.anchor, context));
            break;
        case "requestRenameProject":
            actions.requestRenameProject();
            break;
        case "saveDescription":
            void actions.saveDescription(command.text, command.version);
            break;
        case "addFolder":
            actions.addFolder();
            break;
        case "requestRemoveFolder":
            actions.requestRemoveFolder(command.folder);
            break;
        case "confirmRemoveFolder":
            actions.confirmRemoveFolder(command.folder);
            break;
        case "cancelRemoveFolder":
            actions.cancelRemoveFolder();
            break;
        case "revealFolder":
            actions.revealFolder(command.folder);
            break;
        case "enterRoot":
            actions.enterRoot(command.path);
            break;
        case "enterFolder":
            actions.enterFolder(command.path);
            break;
        case "leaveFolder":
            actions.leaveFolder();
            break;
        case "goBack":
            actions.goBack();
            break;
        case "loadFilePage":
            actions.loadFilePage(command.page);
            break;
        case "openFile":
            actions.openFile(command.path);
            break;
        case "openArtifact":
            actions.openArtifact(command.sessionId, command.name);
            break;
    }
    return true;
}

function toWindowAnchor(anchor: { readonly x: number; readonly y: number }, context: ProjectPanelRouterContext): { x: number; y: number } {
    const zoom = context.zoom > 0 ? context.zoom : 1;
    return {
        x: Math.round(context.bounds.x + anchor.x / zoom),
        y: Math.round(context.bounds.y + anchor.y / zoom),
    };
}

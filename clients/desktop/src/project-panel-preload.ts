import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { ProjectPanelBridge, ProjectPanelCommand } from "../../ui/src/projects/panel-protocol.ts";
import { CHANNELS } from "./channels.ts";

// The panel page only ever sees snapshots and commands. It has no host socket, desktop bridge or
// other main-window API.
const bridge: ProjectPanelBridge = {
    onSnapshot(listener: (value: unknown) => void): () => void {
        const handler = (_event: IpcRendererEvent, value: unknown): void => listener(value);
        ipcRenderer.on(CHANNELS.projectPanelSnapshot, handler);
        return () => { ipcRenderer.removeListener(CHANNELS.projectPanelSnapshot, handler); };
    },
    ready(): void {
        ipcRenderer.send(CHANNELS.projectPanelReady);
    },
    send(command: ProjectPanelCommand): void {
        ipcRenderer.send(CHANNELS.projectPanelCommand, command);
    },
};

contextBridge.exposeInMainWorld("veraProjectPanel", bridge);

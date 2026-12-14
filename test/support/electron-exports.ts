// A module mock cannot gain exports after its first import, so every electron mock spreads these names.
export const ELECTRON_EXPORTS = {
    app: undefined,
    BrowserWindow: undefined,
    contextBridge: undefined,
    dialog: undefined,
    ipcMain: undefined,
    ipcRenderer: undefined,
    Menu: undefined,
    protocol: undefined,
    session: undefined,
    shell: undefined,
    utilityProcess: undefined,
    webContents: undefined,
    WebContentsView: undefined,
    webUtils: undefined,
};

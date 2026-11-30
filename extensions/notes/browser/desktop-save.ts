export interface DesktopSave {
    saveFile(suggestedName: string, prepare: () => Promise<string>): Promise<"saved" | "cancelled">;
}

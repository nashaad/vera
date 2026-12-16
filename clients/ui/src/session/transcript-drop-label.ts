export const NOTE_DROP_LABEL = "Drop note to reference";

export function transcriptDropEnabled(attachEnabled: boolean, connected: boolean, ended: boolean, detached: boolean, current: boolean): boolean {
    return attachEnabled && connected && !ended && !detached && current;
}

export function transcriptDropLabel(transfer: Pick<DataTransfer, "types" | "items">): string | undefined {
    if (!transfer.types.includes("Files")) return undefined;
    const files = Array.from(transfer.items).filter((item) => item.kind === "file");
    return files.length > 0 && files.every((item) => item.type.startsWith("image/"))
        ? "Drop images to attach"
        : "Drop files to attach";
}

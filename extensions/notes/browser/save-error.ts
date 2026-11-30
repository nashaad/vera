const NOTE_TOO_LARGE = "note text exceeds the 1 MiB limit (1048576 bytes)";

export function saveErrorMessage(message: string | undefined, platform: string): string {
    if (message === NOTE_TOO_LARGE) return "Save failed: this note is over the 1 MiB limit. Shorten it to save.";
    const detail = (message ?? "Please try again").trim().replace(/\.+$/, "") || "Please try again";
    const shortcut = /^Mac/i.test(platform) ? "Cmd+S" : "Ctrl+S";
    return `Save failed: ${detail}. Press ${shortcut} to retry.`;
}

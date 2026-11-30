import { expect, test } from "bun:test";
import { saveErrorMessage } from "../../../extensions/notes/browser/save-error.ts";

test("@core save errors use clear limits and one period before the platform shortcut", () => {
    const limit = "note text exceeds the 1 MiB limit (1048576 bytes)";
    expect(saveErrorMessage(limit, "MacIntel")).toBe("Save failed: this note is over the 1 MiB limit. Shorten it to save.");
    expect(saveErrorMessage(limit, "Linux x86_64")).toBe("Save failed: this note is over the 1 MiB limit. Shorten it to save.");
    expect(saveErrorMessage("permission denied", "MacIntel")).toBe("Save failed: permission denied. Press Cmd+S to retry.");
    expect(saveErrorMessage("permission denied. ", "Linux x86_64")).toBe("Save failed: permission denied. Press Ctrl+S to retry.");
    expect(saveErrorMessage("permission denied...", "Win32")).toBe("Save failed: permission denied. Press Ctrl+S to retry.");
    expect(saveErrorMessage(undefined, "MacIntel")).toBe("Save failed: Please try again. Press Cmd+S to retry.");
});

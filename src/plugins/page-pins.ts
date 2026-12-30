// Removing an extension forgets the sidebar pins of its pages, in the pin file the desktop keeps.
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

import { desktopPinsPathIn } from "../profile-paths.ts";

// A file that is absent or unreadable is left for the desktop, and never fails the removal.
export function removePagePins(veraHome: string, extensionId: string): void {
    const path = desktopPinsPathIn(veraHome);
    const temporary = `${path}.${process.pid}.tmp`;
    try {
        const saved = JSON.parse(readFileSync(path, "utf8")) as { readonly pages?: readonly string[] };
        const pages = saved.pages ?? [];
        // A pin is "<extension id>/<page id>".
        const kept = pages.filter((key) => !key.startsWith(`${extensionId}/`));
        if (kept.length === pages.length) return;
        writeFileSync(temporary, `${JSON.stringify({ ...saved, pages: kept })}\n`, { mode: 0o600 });
        renameSync(temporary, path);
    } catch {
        rmSync(temporary, { force: true });
    }
}

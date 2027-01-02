import { feedbackAvailable } from "../overlays/feedback-available.ts";
import { openOverlay } from "../overlays/store.ts";
import { OVERLAY_COMMANDS, type Overlay } from "./overlay-ids.ts";
import type { CommandRegistry } from "./registry.ts";

export { OVERLAY_COMMANDS };

export function registerOverlayCommands(registry: CommandRegistry): () => void {
    // Feedback has no command unless the window has its bridge, so the palette and menus leave it out.
    const overlays = (Object.keys(OVERLAY_COMMANDS) as Overlay[]).filter((overlay) => overlay !== "feedback" || feedbackAvailable());
    const disposers = overlays.map((overlay) => registry.register({
        ...OVERLAY_COMMANDS[overlay],
        run: () => openOverlay(overlay),
    }));
    return () => {
        for (const dispose of disposers) dispose();
    };
}

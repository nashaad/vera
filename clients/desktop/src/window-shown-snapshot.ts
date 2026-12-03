import type { DesktopEvent } from "../../ui/src/protocol/bridge.ts";

export function createWindowShownSnapshot(): {
    record(event: DesktopEvent): void;
    getSnapshot(): boolean | undefined;
} {
    let shown: boolean | undefined;
    return {
        record: (event) => {
            if (event.type === "window_shown") shown = event.shown;
        },
        getSnapshot: () => shown,
    };
}

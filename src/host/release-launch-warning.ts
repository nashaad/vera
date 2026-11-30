import { createHostLogger, defaultHostLogPath } from "./host-log.ts";

export function releaseLaunchWarning(home?: string): (message: string) => void {
    return (message) => {
        try {
            const log = createHostLogger({ path: defaultHostLogPath(home) });
            log({ type: "release_bun_fallback", level: "warn", message });
        } catch {}
    };
}

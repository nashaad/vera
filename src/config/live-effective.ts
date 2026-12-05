import { defaultVeraConfigPath, type LoadVeraConfigOptions, type VeraConfig } from "../config.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import { loadEffectiveVeraConfig, unavailableVeraConfig } from "./effective.ts";

export function createLiveEffectiveVeraConfigReader(
    initial: VeraConfig,
    options: LoadVeraConfigOptions = {},
): () => VeraConfig {
    let current = initial;
    let stamp: ReturnType<typeof fileReadStamp>;
    return () => {
        const path = options.path ?? defaultVeraConfigPath();
        const next = fileReadStamp(path);
        if (next === undefined || next === stamp) return current;
        try {
            const read = loadEffectiveVeraConfig(options);
            if (read !== undefined) current = read.config;
        } catch {
            current = unavailableVeraConfig("unreadable").config;
        }
        stamp = next;
        return current;
    };
}

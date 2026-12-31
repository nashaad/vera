import { defaultVeraConfigPath, type LoadVeraConfigOptions, type VeraConfig } from "../config.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import { guardUnusableConfig, noteAirlockUse } from "./airlock-guard.ts";
import { loadEffectiveVeraConfig, unavailableVeraConfig } from "./effective.ts";

export function createLiveEffectiveVeraConfigReader(
    initial: VeraConfig,
    options: LoadVeraConfigOptions & { readonly onChange?: () => void } = {},
): () => VeraConfig {
    let current = initial;
    let stamp: ReturnType<typeof fileReadStamp>;
    const { onChange, ...loadOptions } = options;
    noteAirlockUse(loadOptions.path ?? defaultVeraConfigPath(), initial);
    return () => {
        const path = loadOptions.path ?? defaultVeraConfigPath();
        const next = fileReadStamp(path);
        if (next === undefined || next === stamp) return current;
        try {
            const read = loadEffectiveVeraConfig(loadOptions);
            if (read !== undefined) current = read.config;
        } catch {
            current = guardUnusableConfig(path, unavailableVeraConfig("unreadable").config);
        }
        stamp = next;
        onChange?.();
        return current;
    };
}

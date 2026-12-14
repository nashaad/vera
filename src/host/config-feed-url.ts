import { envReferenceName, resolveConfigEnvReference } from "../config/env-reference.ts";
import { isUserProviderUrl } from "../providers/endpoint-url.ts";
import type { HostLog } from "./host-log.ts";

export function resolveFeedUrl(
    value: string | undefined,
    setting: "model_feed_url" | "curated_models_url",
    log: HostLog,
    env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
    if (value === undefined) return undefined;
    const variable = envReferenceName(value);
    if (variable === undefined) return value;
    try {
        const url = resolveConfigEnvReference(value, setting, env);
        if (!isUserProviderUrl(url)) {
            log({ type: "config_env_url_invalid", message: `Setting ${setting} references ${variable}, which is not an HTTP or HTTPS URL` });
            return undefined;
        }
        return url;
    } catch (error) {
        log({ type: "config_env_url_invalid", message: error instanceof Error ? error.message : `Setting ${setting} references ${variable}, which is unavailable` });
        return undefined;
    }
}

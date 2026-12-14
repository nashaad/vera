import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { providerCatalogCacheDir } from "../model/catalog-cache.ts";
import type { VeraConfig } from "../config.ts";
import { envReferenceName, resolveConfigEnvReference } from "../config/env-reference.ts";
import { isUserProviderUrl } from "./endpoint-url.ts";
import type { ProviderDescriptor } from "./registry.ts";

function readIdentityKey(path: string): Buffer {
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size !== 32) throw new Error("Invalid endpoint identity key");
        const key = Buffer.alloc(32);
        if (readSync(fd, key, 0, key.length, 0) !== key.length) throw new Error("Invalid endpoint identity key");
        return key;
    } finally {
        closeSync(fd);
    }
}

function endpointIdentityKey(cacheDir: string): Buffer {
    const path = join(cacheDir, ".endpoint-identity-key");
    try {
        return readIdentityKey(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const temporary = join(cacheDir, `.endpoint-identity-${randomUUID()}.tmp`);
    try {
        writeFileSync(temporary, randomBytes(32), { flag: "wx", mode: 0o600 });
        try {
            linkSync(temporary, path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
    } finally {
        try { unlinkSync(temporary); } catch {}
    }
    return readIdentityKey(path);
}

export function providerEndpointIdentity(reference: string, endpoint: string, cacheDir = providerCatalogCacheDir()): string {
    const digest = createHmac("sha256", endpointIdentityKey(cacheDir)).update(endpoint).digest("hex");
    return `${reference}#${digest}`;
}

export class ConfigEnvEndpointError extends Error {
    constructor(setting: string, variable: string) {
        super(`Setting ${setting} references ${variable}, which must contain an HTTP(S) URL`);
        this.name = "ConfigEnvEndpointError";
    }
}

export function resolveProviderEndpoint(
    provider: ProviderDescriptor,
    config: Pick<VeraConfig, "providers" | "provider_endpoints">,
    env: Readonly<Record<string, string | undefined>> = process.env,
): ProviderDescriptor {
    const raw = provider.baseUrl;
    if (raw === undefined) return provider;
    const variable = envReferenceName(raw);
    if (variable === undefined) return provider;
    const setting = config.provider_endpoints?.[provider.id] !== undefined
        ? `provider_endpoints.${provider.id}`
        : `providers.${provider.id}.base_url`;
    const baseUrl = resolveConfigEnvReference(raw, setting, env);
    if (!isUserProviderUrl(baseUrl)) {
        throw new ConfigEnvEndpointError(setting, variable);
    }
    return { ...provider, baseUrl };
}

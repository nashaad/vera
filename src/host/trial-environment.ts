import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { VeraConfig } from "../config.ts";
import { configuredProviders } from "../providers/registry.ts";
import { configuredHostEnvironmentNames, hostEnvironmentPath, isSeededHostEnvironmentValue } from "./host-environment.ts";

// Writes a trial home's machine/env once, with only the names its config can use.
export function seedTrialHostEnvironmentFile(veraHome: string, source: NodeJS.ProcessEnv): void {
    const home = resolve(veraHome);
    const path = hostEnvironmentPath(home);
    if (existsSync(path)) return;
    const lines = trialHostEnvironmentNames(home)
        .filter((name) => isSeededHostEnvironmentValue(source[name]))
        .map((name) => `${name}=${source[name]}`);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, lines.length === 0 ? "" : `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    chmodSync(path, 0o600);
}

export function trialHostEnvironmentNames(veraHome: string): string[] {
    const names = configuredHostEnvironmentNames(veraHome);
    for (const name of selectedProviderKeyNames(veraHome)) names.add(name);
    return [...names].sort();
}

// The key variable of the provider the config selects, and of each provider it declares.
function selectedProviderKeyNames(veraHome: string): string[] {
    const config = readConfigObject(join(veraHome, "config.json"));
    if (config === undefined) return [];
    const selected = new Set<string>(typeof config.provider === "string" ? [config.provider] : []);
    if (isRecord(config.providers)) {
        for (const id of Object.keys(config.providers)) selected.add(id);
    }
    const providers = configuredProviders(config as Pick<VeraConfig, "providers" | "provider_endpoints">);
    return providers
        .filter((provider) => selected.has(provider.id) && provider.envVar !== undefined)
        .map((provider) => provider.envVar as string);
}

function readConfigObject(path: string): Record<string, unknown> | undefined {
    try {
        const value: unknown = JSON.parse(readFileSync(path, "utf8"));
        return isRecord(value) ? value : undefined;
    } catch {
        return undefined;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

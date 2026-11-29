import {
    readFileSync,
    realpathSync,
    statSync,
} from "node:fs";
import {
    dirname,
    isAbsolute,
    join,
    relative,
    resolve,
    sep,
} from "node:path";

import {
    parseExtensionContributions,
    type ExtensionContributions,
} from "./contributions.ts";

export const EXTENSION_MANIFEST_FILENAME = "vera.extension.json";
export const VERA_EXTENSION_SDK_VERSION = "1";

export interface ExtensionManifest {
    readonly id: string;
    readonly version: string;
    readonly sdk: typeof VERA_EXTENSION_SDK_VERSION;
    readonly entrypoint: string;
    readonly capabilities: readonly string[];
    readonly openRequests: readonly string[];
    readonly contributes: ExtensionContributions;
    // Tools that may declare an extension.storage operation and so skip review.
    readonly unreviewedTools: readonly string[];
}

export interface LoadedExtensionManifest {
    readonly directory: string;
    readonly manifestPath: string;
    readonly entrypointPath: string;
    readonly manifest: ExtensionManifest;
}

export function loadExtensionManifest(
    configuredDirectory: string,
): LoadedExtensionManifest {
    const { directory, manifestPath, manifest } = loadExtensionManifestMetadata(configuredDirectory);
    const entrypointPath = realEntrypoint(directory, manifest.entrypoint);
    return { directory, manifestPath, entrypointPath, manifest };
}

export function loadExtensionManifestMetadata(configuredDirectory: string): {
    readonly directory: string;
    readonly manifestPath: string;
    readonly manifest: ExtensionManifest;
} {
    const directory = realDirectory(configuredDirectory);
    const manifestPath = realFileWithin(
        directory,
        join(directory, EXTENSION_MANIFEST_FILENAME),
        "manifest",
    );
    const value = readJson(manifestPath);
    const manifest = parseExtensionManifest(value);
    if (manifest === undefined) {
        throw new Error(
            `Invalid Vera extension manifest at ${manifestPath}`,
        );
    }

    return { directory, manifestPath, manifest };
}

export function parseExtensionManifest(
    value: unknown,
): ExtensionManifest | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }

    const capabilities = parseCapabilities(value.capabilities);
    const unreviewedTools = parseUnreviewedTools(value.unreviewed_tools);
    const openRequests = parseOpenRequests(value.open_requests);
    if (
        typeof value.id !== "string"
        || !isExtensionId(value.id)
        || typeof value.version !== "string"
        || value.version.trim().length === 0
        || value.sdk !== VERA_EXTENSION_SDK_VERSION
        || typeof value.entrypoint !== "string"
        || value.entrypoint.trim().length === 0
        || isAbsolute(value.entrypoint)
        || capabilities === undefined
        || unreviewedTools === undefined
        || openRequests === undefined
    ) {
        return undefined;
    }

    return {
        id: value.id,
        version: value.version.trim(),
        sdk: VERA_EXTENSION_SDK_VERSION,
        entrypoint: value.entrypoint,
        capabilities,
        openRequests,
        contributes: parseExtensionContributions(value.contributes, value.id),
        unreviewedTools,
    };
}

export function isExtensionRequestName(value: string): boolean {
    return /^[a-z][a-z0-9-]{0,63}$/.test(value);
}

function parseOpenRequests(value: unknown): readonly string[] | undefined {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return undefined;
    const names: string[] = [];
    const seen = new Set<string>();
    for (const name of value) {
        if (typeof name !== "string" || !isExtensionRequestName(name) || seen.has(name)) return undefined;
        seen.add(name);
        names.push(name);
    }
    return names;
}

function parseUnreviewedTools(value: unknown): readonly string[] | undefined {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return undefined;
    const names: string[] = [];
    for (const name of value) {
        if (typeof name !== "string" || !/^[a-z][a-z0-9_]*$/.test(name) || names.includes(name)) {
            return undefined;
        }
        names.push(name);
    }
    return names;
}

export function extensionServesHost(manifest: ExtensionManifest): boolean {
    return manifest.capabilities.some((capability) => !capability.startsWith("client."))
        || hasContributions(manifest);
}

function hasContributions(manifest: ExtensionManifest): boolean {
    return manifest.contributes.watches.length > 0
        || manifest.contributes.sidecars.length > 0
        || manifest.contributes.pages.length > 0;
}

function realDirectory(configuredDirectory: string): string {
    let directory: string;
    try {
        directory = realpathSync(resolve(configuredDirectory));
    } catch (error) {
        throw new Error(
            `Vera extension directory is unavailable at ${configuredDirectory}: ${errorMessage(error)}`,
        );
    }

    if (!statSync(directory).isDirectory()) {
        throw new Error(`Vera extension path is not a directory: ${directory}`);
    }
    return directory;
}

function realEntrypoint(directory: string, entrypoint: string): string {
    const candidate = resolve(directory, entrypoint);
    if (!isWithin(directory, candidate)) {
        throw new Error(
            `Vera extension entrypoint leaves its directory: ${entrypoint}`,
        );
    }

    return realFileWithin(directory, candidate, "entrypoint");
}

export function realFileWithin(
    directory: string,
    candidate: string,
    kind: "manifest" | "entrypoint" | "page module",
): string {
    let path: string;
    try {
        path = realpathSync(candidate);
    } catch (error) {
        throw new Error(
            `Vera extension ${kind} is unavailable at ${candidate}: ${errorMessage(error)}`,
        );
    }

    if (!isWithin(directory, path) || !statSync(path).isFile()) {
        throw new Error(
            `Vera extension ${kind} must be a file inside ${directory}`,
        );
    }
    return path;
}

function readJson(path: string): unknown {
    let source: string;
    try {
        source = readFileSync(path, "utf8");
    } catch (error) {
        throw new Error(
            `Vera extension manifest is unavailable at ${path}: ${errorMessage(error)}`,
        );
    }

    try {
        return JSON.parse(source);
    } catch (error) {
        throw new Error(
            `Invalid JSON in Vera extension manifest at ${path}: ${errorMessage(error)}`,
        );
    }
}

function parseCapabilities(value: unknown): readonly string[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }

    const capabilities = value.map((capability) =>
        typeof capability === "string" ? capability.trim() : ""
    );
    if (
        capabilities.some((capability) => capability.length === 0)
        || new Set(capabilities).size !== capabilities.length
    ) {
        return undefined;
    }
    return capabilities;
}

function isExtensionId(value: string): boolean {
    return /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object"
        && value !== null
        && !Array.isArray(value);
}

function isWithin(directory: string, candidate: string): boolean {
    const path = relative(directory, candidate);
    return path === ""
        || (path !== ".."
            && !path.startsWith(`..${sep}`)
            && !isAbsolute(path));
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

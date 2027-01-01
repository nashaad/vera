import { resolveHostLoad } from "../airlock/host-loads.ts";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";

import {
    agentNameFromPath,
    DEFAULT_AGENT,
    MAX_AGENT_BYTES,
    parseAgentDefinition,
    type AgentDefinition,
    type ParseAgentOptions,
} from "./definition.ts";
import { veraProfileDirectory } from "../profile-paths.ts";
import { runtimePath } from "../release/runtime-path.ts";
import { readRegularFileText } from "../store/regular-file.ts";
import {
    readPluginCatalog,
    type PluginCatalog,
    type PluginRoot,
} from "../plugins/catalog.ts";

declare const __VERA_BUNDLED_AGENTS_DIRECTORY__: string | undefined;

export type AgentScope = "system" | "project" | "user" | "extension" | "plugin";

export interface CatalogAgent {
    readonly definition: AgentDefinition;
    readonly scope: AgentScope;
    readonly path?: string;
    readonly writable: boolean;
    readonly plugin?: string;
}

export interface AgentCatalog {
    readonly agents: readonly CatalogAgent[];
    readonly notices: readonly string[];
}

export function bundledAgentDirectory(): string {
    const directory = typeof __VERA_BUNDLED_AGENTS_DIRECTORY__ === "string"
        ? __VERA_BUNDLED_AGENTS_DIRECTORY__
        : "bundled";
    return runtimePath(join(import.meta.dir, directory), "src/agents/bundled");
}

export function userAgentDirectory(): string {
    return join(veraProfileDirectory(), "agents");
}

export function repoAgentDirectory(repoRoot: string): string {
    return join(repoRoot, ".vera", "agents");
}

export interface LoadAgentCatalogOptions extends ParseAgentOptions {
    readonly repoRoot?: string;
    readonly systemDirectory?: string;
    readonly userDirectory?: string;
    readonly repoDirectory?: string;
    readonly registered?: readonly AgentDefinition[];
    readonly pluginRoots?: readonly PluginRoot[];
    readonly pluginCatalog?: PluginCatalog;
}

export async function loadAgentCatalog(
    options: LoadAgentCatalogOptions,
): Promise<AgentCatalog> {
    const notices: string[] = [];
    const byName = new Map<string, CatalogAgent>();

    for (const agent of await readRoot(
        options.systemDirectory ?? bundledAgentDirectory(),
        "system",
        notices,
        options,
        { writable: false },
    )) {
        byName.set(agent.definition.name, agent);
    }
    for (const definition of options.registered ?? []) {
        const previous = byName.get(definition.name);
        if (previous?.scope === "system") {
            notices.push(
                `agent ${definition.name}: extension definition shadows the system one`,
            );
        }
        byName.set(definition.name, {
            definition,
            scope: "extension",
            writable: false,
        });
    }
    const pluginCatalog = options.pluginCatalog
        ?? (options.pluginRoots === undefined ? readPluginCatalog() : undefined);
    notices.push(...(pluginCatalog?.warnings ?? []));
    for (const root of options.pluginRoots ?? pluginCatalog?.agent_roots ?? []) {
        for (const agent of await readRoot(root.path, "plugin", notices, options, {
            plugin: root.plugin,
            writable: false,
        })) {
            const previous = byName.get(agent.definition.name);
            if (previous !== undefined) {
                notices.push(
                    `agent ${agent.definition.name}: plugin ${root.plugin} definition shadows the ${previous.scope} one`,
                );
            }
            byName.set(agent.definition.name, agent);
        }
    }
    const repoPath = options.repoDirectory
        ?? (options.repoRoot === undefined
            ? undefined
            : repoAgentDirectory(options.repoRoot));
    for (
        const root of [
            {
                scope: "user" as const,
                path: options.userDirectory ?? userAgentDirectory(),
            },
            ...(repoPath === undefined
                ? []
                : [{ scope: "project" as const, path: repoPath }]),
        ]
    ) {
        const confineTo = root.scope === "project" ? options.repoRoot : undefined;
        for (const agent of await readRoot(root.path, root.scope, notices, options, { confineTo })) {
            const previous = byName.get(agent.definition.name);
            if (previous !== undefined) {
                const previousLabel = previous.plugin === undefined
                    ? previous.scope
                    : `plugin ${previous.plugin}`;
                notices.push(
                    `agent ${agent.definition.name}: ${root.scope === "project" ? "repo" : root.scope} definition shadows the ${previousLabel} one`,
                );
            }
            byName.set(agent.definition.name, agent);
        }
    }

    if (!byName.has(DEFAULT_AGENT.name)) {
        byName.set(DEFAULT_AGENT.name, {
            definition: DEFAULT_AGENT,
            scope: "system",
            writable: false,
        });
    }
    return {
        agents: [...byName.values()].sort((left, right) =>
            left.definition.name < right.definition.name ? -1 : 1
        ),
        notices,
    };
}

export function findCatalogAgent(
    catalog: AgentCatalog,
    name: string,
): CatalogAgent | undefined {
    return catalog.agents.find((agent) => agent.definition.name === name);
}

async function readRoot(
    directory: string,
    scope: AgentScope,
    notices: string[],
    options: ParseAgentOptions,
    extra: { readonly plugin?: string; readonly writable?: boolean; readonly confineTo?: string } = {},
): Promise<readonly CatalogAgent[]> {
    let names: readonly string[];
    try {
        names = await readdir(directory);
    } catch {
        return [];
    }
    const agents: CatalogAgent[] = [];
    for (const entry of names.filter((name) => name.endsWith(".md")).sort()) {
        const path = join(directory, entry);
        const allowed = extra.confineTo === undefined
            ? resolveHostLoad(path, directory, false)
            : resolveHostLoad(path, extra.confineTo);
        if ("refusal" in allowed) {
            notices.push(`agent ${path}: ${allowed.refusal}`);
            continue;
        }
        try {
            const source = await readAgentFile(allowed.path, scope);
            agents.push({
                definition: parseAgentDefinition(
                    agentNameFromPath(entry),
                    source,
                    options,
                ),
                scope,
                path,
                writable: extra.writable ?? true,
                ...(extra.plugin === undefined ? {} : { plugin: extra.plugin }),
            });
        } catch (error) {
            notices.push(
                `agent ${path}: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        }
    }
    return agents;
}

// A repo decides what its agent files link to, and the text becomes a prompt.
async function readAgentFile(path: string, scope: AgentScope): Promise<string> {
    if (scope === "project") {
        const { isSecretFile } = await import("../engine/secret-files.ts");
        if (isSecretFile(await realpath(path))) {
            throw new Error("links to a file that holds secrets, so it was skipped");
        }
    }
    return readRegularFileText(path, MAX_AGENT_BYTES);
}

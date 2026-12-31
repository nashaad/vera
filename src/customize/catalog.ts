import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCatalog } from "../agents/catalog.ts";
import { loadSkillCatalog, type CatalogSkill } from "../skills/catalog.ts";
import {
    loadRepoInstructions,
    loadUserInstructions,
} from "../engine/repo-instructions.ts";
import { loadMemory, MEMORY_ENABLED, type InstructionRoot } from "../engine/memory.ts";
import { loadRules, ruleDirectories } from "../engine/rules.ts";
import { listExtensions } from "../extensions/manager.ts";
import { homeSkillConfig } from "../skills/sources.ts";
import { loadExtensionManifest } from "../extensions/manifest.ts";
import { withoutPluginExtensionPaths } from "../extensions/plugin-paths.ts";
import { pluginDirectoryIn, selectedVeraHome } from "../profile-paths.ts";
import { readPluginCatalog, type PluginCatalog } from "../plugins/catalog.ts";
import { pluginContentsLine, pluginSummaryLine } from "../plugins/components.ts";
import type { CustomizationCatalog, CustomizationSource } from "./types.ts";

const MAX_PREVIEW_BYTES = 256 * 1024;

function skillScopeLabel(skill: CatalogSkill): string {
    if (skill.plugin !== undefined) return `plugin ${skill.plugin}`;
    return skill.extensionId === undefined ? skill.scope : `extension ${skill.extensionId}`;
}

// Without a workspace only what the home holds is listed: its AGENTS.md, skills, agents, extensions, rules and memory.
export async function loadCustomizationCatalog(options: {
    readonly workspace?: string;
    readonly instructionRoot?: InstructionRoot;
    readonly agents: AgentCatalog;
    readonly pluginCatalog?: PluginCatalog;
}): Promise<CustomizationCatalog> {
    const pluginCatalog = options.pluginCatalog ?? readPluginCatalog();
    const home = selectedVeraHome();
    const sources: CustomizationSource[] = pluginCatalog.plugins.map((record) => ({
        id: `plugins:${record.name}`, category: "plugins",
        name: record.name, description: pluginSummaryLine(record.components),
        about: record.description ?? pluginContentsLine(record.components),
        contents: pluginContentsLine(record.components),
        scope: "plugin", plugin: record.name, path: pluginDirectoryIn(home, record.name),
        content: "", editable: false, contextIds: [],
        status: record.enabled ? "enabled" : "disabled",
    }));
    const warnings: string[] = [...options.agents.notices];
    async function add(source: CustomizationSource): Promise<void> {
        if (source.path === undefined) {
            sources.push(source);
            return;
        }
        try {
            const info = await stat(source.path);
            if (!info.isFile() || info.size > MAX_PREVIEW_BYTES) {
                throw new Error("Preview requires a regular file under 256 KiB");
            }
            const content = await readFile(source.path, "utf8");
            if (Buffer.byteLength(content) > MAX_PREVIEW_BYTES) {
                throw new Error("File grew beyond the preview limit");
            }
            sources.push({ ...source, content });
        } catch (error) {
            sources.push({ ...source, content: String(error), editable: false, status: "unreadable" });
        }
    }
    for (const row of options.agents.agents) {
        if (row.definition.hidden === true) continue;
        await add({
            id: `agents:${row.definition.name}`, category: "agents",
            name: row.definition.name, description: row.definition.description ?? "",
            scope: row.scope, path: row.path, editable: row.writable,
            ...(row.plugin === undefined ? {} : { plugin: row.plugin }),
            content: JSON.stringify({ ...row.definition, instructions: undefined }, null, 4)
                + "\n\n" + row.definition.instructions,
            contextIds: [`agent:${row.definition.name}`],
        });
    }
    const skills = await loadSkillCatalog({
        ...(options.workspace === undefined ? {} : { repoRoot: options.workspace }),
        pluginCatalog,
        pluginRoots: pluginCatalog.skill_roots,
    });
    warnings.push(...skills.warnings, ...skills.pluginWarnings);
    for (const row of skills.skills) {
        await add({
            id: `skills:${row.metadata.name}`, category: "skills",
            name: row.metadata.name, description: row.metadata.description,
            scope: skillScopeLabel(row), path: row.skillPath, editable: row.scope === "user" || row.scope === "project",
            content: row.instructions, contextIds: [row.skillPath],
            ...(row.plugin === undefined ? {} : { plugin: row.plugin }),
            status: row.metadata.disableModelInvocation ? "explicit invocation only" : "available",
        });
    }
    for (const row of skills.disabledSkills) {
        await add({
            id: `skills:${row.metadata.name}`, category: "skills",
            name: row.metadata.name, description: row.metadata.description,
            scope: skillScopeLabel(row), path: row.skillPath, editable: row.scope === "user" || row.scope === "project",
            content: row.instructions, contextIds: [],
            ...(row.plugin === undefined ? {} : { plugin: row.plugin }),
            status: "disabled",
        });
    }
    const userInstructions = await loadUserInstructions();
    warnings.push(...userInstructions.warnings);
    for (const file of userInstructions.files) {
        await add({
            id: `instructions:${file.path}`, category: "instructions",
            name: file.name, description: "User instructions and imports",
            scope: "user", path: file.path, editable: true,
            content: file.content, contextIds: [file.path],
        });
    }
    const instructions = options.workspace === undefined
        ? { files: [], warnings: [] }
        : await loadRepoInstructions(options.workspace);
    warnings.push(...instructions.warnings);
    for (const file of instructions.files) {
        await add({
            id: `instructions:${file.path}`, category: "instructions",
            name: file.name, description: "Repo instructions and imports",
            scope: "project", path: file.path, editable: true,
            content: file.content, contextIds: [file.path],
        });
    }
    const rules = await loadRules(ruleDirectories(options.workspace));
    warnings.push(...rules.warnings.map((warning) => warning.message));
    for (const rule of rules.rules) {
        await add({
            id: `instructions:${rule.path}`, category: "instructions",
            name: rule.displayPath,
            description: rule.paths.length === 0
                ? `${rule.scope === "user" ? "User" : "Repo"} rule, always on`
                : `${rule.scope === "user" ? "User" : "Repo"} rule for ${rule.paths.join(", ")}`,
            scope: rule.scope, path: rule.path, editable: true,
            content: rule.body, contextIds: [rule.path],
        });
    }
    const memory = await loadMemory(options.instructionRoot);
    warnings.push(...memory.warnings);
    for (const file of memory.files) {
        for (const item of [
            { path: file.path, name: "MEMORY.md", contextIds: [file.path] },
            ...file.topics.filter((topic) => topic.availability === "available" || topic.availability === "stale").map((topic) => ({
                path: topic.path, name: topic.title ?? topic.file,
                contextIds: [`${topic.scope}:${topic.file}`],
            })),
        ]) {
            await add({
                id: `memory:${item.path}`, category: "memory", name: item.name,
                description: "Saved memory", scope: file.scope, path: item.path,
                content: "", editable: true, contextIds: item.contextIds,
                status: MEMORY_ENABLED ? "available" : "memory loading disabled",
            });
        }
    }
    // Extensions included with Vera are not listed; /extensions turns them on and off.
    // The skills catalog above already warned if config.json did not load.
    const config = homeSkillConfig();
    const entries: { path: string; enabled: boolean; id: string }[] = withoutPluginExtensionPaths(listExtensions(), home).map((row) => ({
        path: row.path, enabled: row.enabled, id: row.id,
    }));
    const paths = new Set(entries.map((row) => row.path));
    for (const row of withoutPluginExtensionPaths(config?.extensions ?? [], home)) {
        if (paths.has(row.path)) continue;
        paths.add(row.path);
        try {
            const { manifest } = loadExtensionManifest(row.path);
            entries.push({ path: row.path, enabled: row.enabled, id: manifest.id });
        } catch (error) { warnings.push(String(error)); }
    }
    for (const row of entries) {
        await add({
            id: `extensions:user:${row.id}`, category: "extensions",
            name: row.id, description: "Extension manifest", scope: "user",
            path: join(row.path, "vera.extension.json"), content: "",
            editable: true, contextIds: [],
            status: row.enabled ? "enabled" : "disabled",
        });
    }
    return { sources, warnings: [...new Set(warnings)] };
}

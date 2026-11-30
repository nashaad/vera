import {
    existsSync,
    lstatSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    rmdirSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

interface PackageManifest {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
}

interface Dependency {
    name: string;
    required: boolean;
}

interface PackageGraph {
    root: string;
    manifests: Map<string, PackageManifest>;
}

function within(parent: string, path: string): boolean {
    const part = relative(parent, path);
    return part === "" || (part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part));
}

function manifest(graph: PackageGraph, path: string): PackageManifest {
    const cached = graph.manifests.get(path);
    if (cached !== undefined) return cached;
    const file = join(path, "package.json");
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Invalid package manifest at ${file}`);
    }
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
        const value = (parsed as Record<string, unknown>)[field];
        if (value === undefined) continue;
        if (value === null || typeof value !== "object" || Array.isArray(value)
            || Object.values(value).some((version) => typeof version !== "string")) {
            throw new Error(`Invalid ${field} in ${file}`);
        }
    }
    const result = parsed as PackageManifest;
    graph.manifests.set(path, result);
    return result;
}

function dependencies(pkg: PackageManifest, includeDev: boolean): Dependency[] {
    const names = new Map<string, boolean>();
    for (const name of Object.keys(pkg.dependencies ?? {})) names.set(name, true);
    for (const name of Object.keys(pkg.optionalDependencies ?? {})) names.set(name, false);
    for (const name of Object.keys(pkg.peerDependencies ?? {})) {
        if (!names.has(name)) names.set(name, false);
    }
    if (includeDev) {
        for (const name of Object.keys(pkg.devDependencies ?? {})) {
            if (!names.has(name)) names.set(name, false);
        }
    }
    return [...names].map(([name, required]) => ({ name, required }));
}

function resolveDependency(graph: PackageGraph, from: string, dependency: Dependency): string | undefined {
    let directory = from;
    while (within(graph.root, directory)) {
        if (basename(directory) !== "node_modules") {
            const candidate = join(directory, "node_modules", dependency.name);
            if (existsSync(candidate)) {
                const resolved = realpathSync(candidate);
                if (!within(graph.root, resolved)) {
                    throw new Error(`Dependency ${dependency.name} at ${candidate} resolves outside ${graph.root}`);
                }
                return resolved;
            }
        }
        if (directory === graph.root) break;
        directory = dirname(directory);
    }
    if (dependency.required) {
        throw new Error(`Cannot resolve dependency ${dependency.name} from ${from}`);
    }
    return undefined;
}

function visit(graph: PackageGraph, roots: Iterable<string>, includeRootDev = false): Set<string> {
    const visited = new Set<string>();
    const pending = [...roots].map((path) => ({ path, includeDev: includeRootDev }));
    while (pending.length > 0) {
        const current = pending.pop()!;
        if (visited.has(current.path)) continue;
        visited.add(current.path);
        for (const dependency of dependencies(manifest(graph, current.path), current.includeDev)) {
            const resolved = resolveDependency(graph, current.path, dependency);
            if (resolved !== undefined && !visited.has(resolved)) pending.push({ path: resolved, includeDev: false });
        }
    }
    return visited;
}

function workspaceRoots(root: string): string[] {
    const packages = join(root, "packages");
    if (!existsSync(packages)) return [];
    const result: string[] = [];
    for (const name of readdirSync(packages)) {
        const directory = join(packages, name);
        if (existsSync(join(directory, "package.json"))) {
            const resolved = realpathSync(directory);
            if (!within(root, resolved)) throw new Error(`Workspace ${directory} resolves outside ${root}`);
            result.push(resolved);
        }
    }
    return result;
}

function devRoots(graph: PackageGraph, workspaces: readonly string[]): string[] {
    const result: string[] = [];
    for (const workspace of workspaces) {
        for (const name of Object.keys(manifest(graph, workspace).devDependencies ?? {})) {
            const resolved = resolveDependency(graph, workspace, { name, required: false });
            if (resolved !== undefined) result.push(resolved);
        }
    }
    return result;
}

function deepestContaining(paths: ReadonlySet<string>, path: string): string | undefined {
    let best: string | undefined;
    for (const candidate of paths) {
        if (within(candidate, path) && (best === undefined || candidate.length > best.length)) best = candidate;
    }
    return best;
}

function excludedTarget(path: string, excluded: ReadonlySet<string>, retained: ReadonlySet<string>): boolean {
    const drop = deepestContaining(excluded, path);
    if (drop === undefined) return false;
    const keep = deepestContaining(retained, path);
    if (keep !== undefined && keep.length > drop.length) return false;
    for (const candidate of retained) {
        if (within(path, candidate)) return false;
    }
    if (existsSync(join(path, "node_modules"))) return false;
    return true;
}

function removeExcludedLinks(
    from: string,
    to: string,
    excluded: ReadonlySet<string>,
    retained: ReadonlySet<string>,
): void {
    for (const entry of readdirSync(to, { withFileTypes: true })) {
        const source = join(from, entry.name);
        const target = join(to, entry.name);
        if (entry.isSymbolicLink()) {
            let resolved: string;
            try {
                resolved = realpathSync(source);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
                throw error;
            }
            if (excludedTarget(resolved, excluded, retained)) rmSync(target);
        } else if (entry.isDirectory()) {
            removeExcludedLinks(source, target, excluded, retained);
        }
    }
}

function removePackageFiles(path: string, source: string, retained: ReadonlySet<string>): void {
    if (!existsSync(path) || retained.has(source)) return;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
        const target = join(path, entry.name);
        const original = join(source, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
            if (entry.name !== "node_modules") removePackageFiles(target, original, retained);
        } else rmSync(target, { force: true });
    }
    try {
        rmdirSync(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
    }
}

export function pruneWorkspaceDevelopmentDependencies(sourceRoot: string, releaseRoot: string): void {
    const root = realpathSync(sourceRoot);
    const modules = realpathSync(join(root, "node_modules"));
    const graph: PackageGraph = { root, manifests: new Map() };
    const workspaces = workspaceRoots(root);
    const retained = visit(graph, [root], true);
    for (const path of visit(graph, workspaces)) retained.add(path);
    const dev = visit(graph, devRoots(graph, workspaces));
    const excluded = new Set([...dev].filter((path) => within(modules, path) && !retained.has(path)));
    if (excluded.size === 0) return;
    const copiedModules = join(releaseRoot, "node_modules");
    removeExcludedLinks(modules, copiedModules, excluded, retained);
    for (const path of excluded) {
        const copy = join(copiedModules, relative(modules, path));
        if (existsSync(copy) && lstatSync(copy).isDirectory()) removePackageFiles(copy, path, retained);
    }
}

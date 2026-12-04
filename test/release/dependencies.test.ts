import { expect, test } from "bun:test";
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { copyRuntimeEntries } from "../../src/release/assemble.ts";
import { pruneWorkspaceDevelopmentDependencies } from "../../src/release/dependencies.ts";

interface FixturePackage {
    name: string;
    version?: string;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
}

type Layout = "hoisted" | "isolated";

function write(path: string, contents: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
}

function writePackage(path: string, manifest: FixturePackage): void {
    write(join(path, "package.json"), JSON.stringify({ version: "1.0.0", ...manifest }));
    write(join(path, "payload.txt"), `${manifest.name}@${manifest.version ?? "1.0.0"}`);
}

function link(target: string, path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(relative(dirname(path), target), path);
}

async function assembleModules(release: string, source: string): Promise<void> {
    copyRuntimeEntries(release, source);
    cpSync(join(source, "node_modules"), join(release, "node_modules"), { recursive: true, verbatimSymlinks: true });
    pruneWorkspaceDevelopmentDependencies(source, release);
}

function fixture(root: string, layout: Layout): { source: string; release: string } {
    const source = join(root, "source");
    const release = join(root, "release");
    const modules = join(source, "node_modules");
    const workspace = join(source, "packages", "notes");
    for (const directory of ["clients", "config", "docs", "extensions", "src", "packages/notes/src", "packages/markdown-editor/src"]) {
        mkdirSync(join(source, directory), { recursive: true });
    }
    mkdirSync(join(release, "annex"), { recursive: true });
    for (const file of ["index.ts", "tsconfig.json", "bunfig.toml", "packages/notes/LICENSE", "packages/markdown-editor/LICENSE"]) {
        write(join(source, file), "");
    }
    write(join(source, "scripts/release-role-entry.ts"), "console.log('release fixture');\n");
    writePackage(source, {
        name: "release-fixture",
        dependencies: { "prod-main": "*", "@scope/runtime": "*", notes: "*", "@opentui/core": "*" },
        devDependencies: { "root-dev": "*" },
    });
    writePackage(workspace, {
        name: "notes",
        dependencies: { "prod-main": "*", "@scope/runtime": "*" },
        optionalDependencies: { "optional-keep": "*", "optional-missing": "*" },
        peerDependencies: { "peer-keep": "*", "peer-missing": "*" },
        devDependencies: {
            "dev-only": "*",
            "@scope/dev-only": "*",
            "root-dev": "*",
            "root-shared": "*",
            "optional-keep": "*",
            "peer-keep": "*",
            "peer-transitive": "*",
        },
    });
    link(workspace, join(modules, "notes"));
    writePackage(join(source, "packages", "markdown-editor"), { name: "@corvines/markdown-editor" });

    const paths = new Map<string, string>();
    const packages: FixturePackage[] = [
        { name: "@opentui/core" },
        { name: "prod-main", dependencies: { shared: "*", "same-name": "*", "nested-keep": "*" }, peerDependencies: { "peer-transitive": "*" } },
        { name: "@scope/runtime" },
        { name: "optional-keep" },
        { name: "peer-keep" },
        { name: "peer-transitive" },
        { name: "shared" },
        { name: "same-name", version: "1.0.0" },
        { name: "nested-keep" },
        { name: "root-dev", dependencies: { "root-shared": "*", "root-transitive": "*" } },
        { name: "root-shared" },
        { name: "root-transitive" },
        { name: "dev-only", dependencies: { shared: "*", "same-name": "*", "dev-leaf": "*" } },
        { name: "@scope/dev-only" },
        { name: "dev-leaf" },
        { name: "unrelated" },
    ];
    for (const pkg of packages) {
        let path = layout === "hoisted"
            ? join(modules, pkg.name)
            : join(modules, ".bun", `${pkg.name.replace("/", "+")}@${pkg.version ?? "1.0.0"}`, "node_modules", pkg.name);
        if (layout === "hoisted" && pkg.name === "nested-keep") {
            path = join(modules, "dev-only", "node_modules", pkg.name);
        }
        paths.set(pkg.name, path);
        writePackage(path, pkg);
    }
    const devDuplicate = layout === "hoisted"
        ? join(modules, "dev-only", "node_modules", "same-name")
        : join(modules, ".bun", "same-name@2.0.0", "node_modules", "same-name");
    writePackage(devDuplicate, { name: "same-name", version: "2.0.0" });
    writePackage(join(paths.get("dev-only")!, "node_modules", "unrelated-nested"), { name: "unrelated-nested" });
    write(join(paths.get("dev-only")!, "cli.js"), "console.log('dev');\n");
    link(join(paths.get("dev-only")!, "cli.js"), join(modules, ".bin", "dev-only"));
    const tui = paths.get("@opentui/core")!;
    write(join(tui, "index.js"), "export const core = 1;\n");
    write(join(tui, "testing.js"), "export const testing = 1;\n");
    write(join(tui, "parser.worker.js"), '"web-tree-sitter"; "web-tree-sitter/tree-sitter.wasm";\n');

    if (layout === "hoisted") {
        link(paths.get("nested-keep")!, join(paths.get("prod-main")!, "node_modules", "nested-keep"));
    } else {
        for (const name of ["@opentui/core", "prod-main", "@scope/runtime", "optional-keep", "peer-keep", "peer-transitive", "root-dev", "unrelated", "dev-only"]) {
            link(paths.get(name)!, join(modules, name));
        }
        for (const name of ["prod-main", "@scope/runtime", "optional-keep", "peer-keep", "dev-only", "@scope/dev-only", "root-shared"]) {
            link(paths.get(name)!, join(workspace, "node_modules", name));
        }
        for (const [name, dependencies] of [
            ["prod-main", ["shared", "same-name", "nested-keep"]],
            ["root-dev", ["root-shared", "root-transitive"]],
            ["dev-only", ["shared", "dev-leaf"]],
        ] as const) {
            const packagePath = paths.get(name)!;
            const container = name.startsWith("@") ? dirname(dirname(packagePath)) : dirname(packagePath);
            for (const dependency of dependencies) link(paths.get(dependency)!, join(container, dependency));
        }
        link(devDuplicate, join(dirname(paths.get("dev-only")!), "same-name"));
    }
    return { source, release };
}

for (const layout of ["hoisted", "isolated"] as const) {
    test(`@core release excludes only workspace development dependencies in a ${layout} install`, async () => {
        const scratch = mkdtempSync(join(tmpdir(), `vera-release-${layout}-`));
        try {
            const { source, release } = fixture(scratch, layout);
            await assembleModules(release, source);
            const modules = join(release, "node_modules");
            const packageFile = (name: string): string => layout === "hoisted"
                ? join(modules, name, "package.json")
                : join(modules, ".bun", `${name.replace("/", "+")}@1.0.0`, "node_modules", name, "package.json");
            for (const name of ["dev-only", "@scope/dev-only", "dev-leaf"]) {
                expect(existsSync(packageFile(name))).toBe(false);
            }
            const devDuplicate = layout === "hoisted"
                ? join(modules, "dev-only/node_modules/same-name/package.json")
                : join(modules, ".bun/same-name@2.0.0/node_modules/same-name/package.json");
            expect(existsSync(devDuplicate)).toBe(false);
            const devPath = layout === "hoisted"
                ? join(modules, "dev-only")
                : join(modules, ".bun/dev-only@1.0.0/node_modules/dev-only");
            expect(readFileSync(join(devPath, "node_modules/unrelated-nested/payload.txt"), "utf8"))
                .toBe("unrelated-nested@1.0.0");
            expect(readFileSync(join(modules, "dev-only/node_modules/unrelated-nested/payload.txt"), "utf8"))
                .toBe("unrelated-nested@1.0.0");
            expect(existsSync(join(modules, ".bin/dev-only"))).toBe(false);
            for (const name of ["@scope/runtime", "optional-keep", "peer-keep", "peer-transitive", "root-dev", "unrelated"]) {
                expect(existsSync(packageFile(name))).toBe(true);
            }
            const prod = realpathSync(join(modules, "prod-main"));
            const nodeModules = layout === "isolated" ? dirname(prod) : join(prod, "node_modules");
            const resolution = (name: string): string => {
                const local = join(nodeModules, name, "payload.txt");
                return existsSync(local) ? local : join(modules, name, "payload.txt");
            };
            expect(readFileSync(resolution("shared"), "utf8")).toBe("shared@1.0.0");
            expect(readFileSync(resolution("same-name"), "utf8")).toBe("same-name@1.0.0");
            expect(readFileSync(resolution("nested-keep"), "utf8")).toBe("nested-keep@1.0.0");
            expect(readFileSync(packageFile("root-shared"), "utf8")).toContain("root-shared");
            expect(readFileSync(packageFile("root-transitive"), "utf8")).toContain("root-transitive");
            expect(realpathSync(join(modules, "notes"))).toBe(realpathSync(join(release, "packages/notes")));
        } finally {
            rmSync(scratch, { recursive: true, force: true });
        }
    }, 30_000);
}

test("@core release refuses to prune when a required dependency cannot be resolved", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "vera-release-missing-"));
    try {
        const { source, release } = fixture(scratch, "hoisted");
        rmSync(join(source, "node_modules/shared"), { recursive: true });
        await expect(assembleModules(release, source)).rejects.toThrow("shared");
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}, 30_000);

test("@core release refuses to prune when a dependency manifest is malformed", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "vera-release-malformed-"));
    try {
        const { source, release } = fixture(scratch, "hoisted");
        write(join(source, "node_modules/prod-main/package.json"), '{"name":"prod-main","dependencies":17}');
        await expect(assembleModules(release, source)).rejects.toThrow("Invalid dependencies");
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}, 30_000);

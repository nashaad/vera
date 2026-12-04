import { expect, test } from "bun:test";
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

const sourceRoot = resolve(import.meta.dir, "../..");
const entryPoints = [
    "clients/cli/main.ts",
    "clients/host/main.ts",
    "clients/host/session-worker.ts",
];

function builderEntries(path: string): string[] {
    const source = readFileSync(join(sourceRoot, path), "utf8");
    const lists = Array.from(source.matchAll(/const (?:ARC_)?RUNTIME_ENTRIES\s*=\s*\[([\s\S]*?)\]\s*as const/g));
    if (lists.length === 0) throw new Error(`No runtime entry list in ${path}`);
    return lists.flatMap((list) => Array.from(list[1]!.matchAll(/"([^"]+)"/g), (match) => match[1]!));
}

function stageRuntime(root: string, builder: string, excludeDesktop: boolean): void {
    for (const entry of builderEntries(builder)) {
        const source = join(sourceRoot, entry);
        const destination = join(root, entry);
        mkdirSync(dirname(destination), { recursive: true });
        cpSync(source, destination, {
            recursive: true,
            filter: (path) => {
                if (!excludeDesktop || entry !== "clients") return true;
                const suffix = relative(source, path).split(sep)[0];
                return suffix !== "desktop" && suffix !== "ui";
            },
        });
    }
}

function relativeImports(path: string): string[] {
    const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
    const imports: string[] = [];
    function add(node: ts.Node | undefined): void {
        if (node !== undefined && ts.isStringLiteralLike(node) && node.text.startsWith(".")) {
            imports.push(node.text);
        }
    }
    function visit(node: ts.Node): void {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
            add(node.moduleSpecifier);
        } else if (ts.isCallExpression(node)) {
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword
                || (ts.isIdentifier(node.expression) && node.expression.text === "require")) {
                add(node.arguments[0]);
            }
        } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
            add(node.argument.literal);
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
    return imports;
}

function resolveImport(root: string, importer: string, specifier: string): string | undefined {
    const target = resolve(dirname(importer), specifier);
    const prefix = root + sep;
    if (!target.startsWith(prefix)) return undefined;
    const candidates = [target];
    const extension = extname(target);
    if (extension === ".js") candidates.push(target.slice(0, -3) + ".ts", target.slice(0, -3) + ".tsx");
    if (extension === "") {
        for (const suffix of [".ts", ".tsx", ".js", ".jsx", ".json", "/index.ts", "/index.tsx", "/index.js"]) {
            candidates.push(target + suffix);
        }
    }
    return candidates.find((candidate) => {
        if (!existsSync(candidate) || !statSync(candidate).isFile()) return false;
        return realpathSync(candidate).startsWith(realpathSync(root) + sep);
    });
}

function missingImports(root: string): string[] {
    const missing = new Set<string>();
    const visited = new Set<string>();
    const pending = entryPoints.map((entry) => join(root, entry));
    while (pending.length > 0) {
        const current = pending.pop()!;
        if (visited.has(current)) continue;
        visited.add(current);
        if (!existsSync(current)) {
            missing.add(relative(root, current));
            continue;
        }
        if (!/\.[cm]?[jt]sx?$/.test(current)) continue;
        for (const specifier of relativeImports(current)) {
            const target = resolveImport(root, current, specifier);
            if (target === undefined) {
                missing.add(`${relative(root, current)} -> ${specifier}`);
            } else {
                pending.push(target);
            }
        }
    }
    return Array.from(missing).sort();
}

test("relative import checks cover each entry and reject paths outside the runtime", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-import-check-"));
    try {
        mkdirSync(join(root, "clients", "cli"), { recursive: true });
        mkdirSync(join(root, "clients", "host"), { recursive: true });
        writeFileSync(join(root, "clients", "cli", "main.ts"), 'import "../../../outside.ts";');
        writeFileSync(join(root, "clients", "host", "main.ts"), 'import("./missing.ts");');
        writeFileSync(join(root, "clients", "host", "session-worker.ts"), 'import type { Item } from "./missing-type.ts";');
        expect(missingImports(root)).toEqual([
            "clients/cli/main.ts -> ../../../outside.ts",
            "clients/host/main.ts -> ./missing.ts",
            "clients/host/session-worker.ts -> ./missing-type.ts",
        ]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

for (const layout of [
    { name: "npm", builder: "scripts/build-npm-package.ts", excludeDesktop: false, packages: ["arc", "notes"] },
    { name: "release", builder: "src/release/assemble.ts", excludeDesktop: true, packages: ["arc", "markdown-editor", "notes"] },
]) {
    test(`@core ${layout.name} runtime contains its relative import closure`, () => {
        const root = mkdtempSync(join(tmpdir(), `vera-${layout.name}-imports-`));
        try {
            stageRuntime(root, layout.builder, layout.excludeDesktop);
            expect(missingImports(root)).toEqual([]);
            expect(readdirSync(join(root, "packages")).sort()).toEqual(layout.packages);
            expect(readdirSync(join(root, "packages", "arc")).sort()).toEqual(["package.json", "src"]);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    }, 30_000);
}

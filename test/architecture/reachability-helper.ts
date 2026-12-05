import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import ts from "typescript";

const sourcePattern = /\.(?:[cm]?[jt]sx?|css)$/;
const testPattern = /(?:^|\/)(?:test|tests|__tests__|fixtures)(?:\/|$)|(?:^|[.-])(?:test|spec)\.[cm]?[jt]sx?$/;

function files(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
        const path = join(dir, entry.name);
        return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
    });
}

function strings(value: unknown): string[] {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.flatMap(strings);
    if (value && typeof value === "object") return Object.values(value).flatMap(strings);
    return [];
}

export interface ReachabilityResult {
    roots: string[];
    unreachable: string[];
    staleAllowlist: string[];
    errors: string[];
}

export function checkReachability(root: string, allowlist: Record<string, string> = {}): ReachabilityResult {
    root = resolve(root);
    const inScope = ["extensions", "packages"].flatMap(dir => files(join(root, dir)));
    const sources = inScope.filter(path => sourcePattern.test(path) && !testPattern.test(relative(root, path)));
    const roots = new Set<string>();
    const errors: string[] = [];
    const options: ts.CompilerOptions = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, allowJs: true, resolveJsonModule: true };
    const host = ts.sys;
    const resolvePath = (base: string, specifier: string): string | undefined => {
        const exact = resolve(dirname(base), specifier);
        if (specifier.startsWith(".") && existsSync(exact) && sourcePattern.test(exact)) return exact;
        const resolved = ts.resolveModuleName(specifier, base, options, host).resolvedModule?.resolvedFileName;
        if (resolved) {
            const actual = realpathSync(resolved);
            if (!actual.includes("/node_modules/")) return actual;
        }
        const candidate = resolve(dirname(base), specifier);
        return existsSync(candidate) && sourcePattern.test(candidate) ? candidate : undefined;
    };
    const addRoot = (base: string, specifier: string) => {
        const found = resolvePath(base, specifier.startsWith(".") ? specifier : `./${specifier}`);
        if (found) roots.add(found);
        else if (!extname(specifier) || sourcePattern.test(specifier)) errors.push(`${relative(root, base)}: unresolved root ${specifier}`);
    };
    for (const path of inScope) {
        if (path.endsWith("/vera.extension.json") || path.endsWith("/vera.desktop.json")) {
            const manifest = JSON.parse(readFileSync(path, "utf8"));
            if (manifest.entrypoint) addRoot(path, manifest.entrypoint);
            for (const page of manifest.contributes?.pages ?? []) {
                for (const key of ["server", "browser"]) if (page[key]) addRoot(path, page[key]);
            }
            for (const command of manifest.contributes?.commands ?? []) if (command.page) addRoot(path, command.page);
            for (const task of manifest.contributes?.tasks ?? []) if (typeof task.main === "string") addRoot(path, task.main.replace(/\.cjs$/, ".ts"));
        }
        if (path.endsWith("/package.json")) {
            const manifest = JSON.parse(readFileSync(path, "utf8"));
            for (const value of [manifest.exports, manifest.main, manifest.bin]) {
                for (const entry of strings(value)) if (!extname(entry) || sourcePattern.test(entry)) addRoot(path, entry);
            }
        }
    }
    const scanRegistrations = (path: string, ast: ts.SourceFile, add: (specifier: string) => void) => {
        const visit = (node: ts.Node) => {
            if (ts.isPropertyAssignment(node) && /^(entrypoints|entryPoints)$/.test(node.name.getText(ast))) {
                const items = ts.isArrayLiteralExpression(node.initializer)
                    ? node.initializer.elements
                    : ts.isObjectLiteralExpression(node.initializer)
                        ? node.initializer.properties.flatMap(property => ts.isPropertyAssignment(property) ? [property.initializer] : [])
                        : [];
                for (const item of items) if (ts.isStringLiteral(item)) add(item.text);
            }
            if (ts.isCallExpression(node) && node.expression.getText(ast) === "createPageBundle" && node.arguments[1]) {
                const collect = (child: ts.Node) => {
                    if (ts.isNewExpression(child) && child.expression.getText(ast) === "URL" && child.arguments?.[0] && ts.isStringLiteral(child.arguments[0])) add(child.arguments[0].text);
                    ts.forEachChild(child, collect);
                };
                collect(node.arguments[1]);
            }
            ts.forEachChild(node, visit);
        };
        visit(ast);
    };
    const registrationFiles = ["dev", "scripts", "src", "clients"].flatMap(dir => files(join(root, dir)))
        .filter(path => sourcePattern.test(path) && !path.endsWith(".css") && !testPattern.test(relative(root, path)));
    for (const path of registrationFiles) {
        const text = readFileSync(path, "utf8");
        if (!/entry[Pp]oints|createPageBundle/.test(text)) continue;
        const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
        scanRegistrations(path, ast, specifier => addRoot(path, specifier));
    }
    const visited = new Set<string>();
    const runtime = new Set<string>();
    const queue = [...roots].map(path => ({ path, runtime: true }));
    while (queue.length) {
        const current = queue.pop()!;
        const { path } = current;
        if ((current.runtime ? runtime : visited).has(path) || !existsSync(path) || !sourcePattern.test(path)) continue;
        visited.add(path);
        if (current.runtime) runtime.add(path);
        const text = readFileSync(path, "utf8");
        const add = (specifier: string, typeOnly = false) => {
            const found = resolvePath(path, specifier);
            const isRuntime = current.runtime && !typeOnly;
            if (found) {
                queue.push({ path: found, runtime: isRuntime });
                const typed = ts.resolveModuleName(specifier, path, options, host).resolvedModule?.resolvedFileName;
                if (typed && !typed.includes("/node_modules/") && resolve(typed) !== found) queue.push({ path: resolve(typed), runtime: false });
            } else if (specifier.startsWith(".") && (!extname(specifier) || sourcePattern.test(specifier))) errors.push(`${relative(root, path)}: unresolved dependency ${specifier}`);
        };
        if (path.endsWith(".css")) {
            for (const match of text.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) add(match[1]!);
            continue;
        }
        const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        scanRegistrations(path, ast, specifier => add(specifier.startsWith(".") ? specifier : `./${specifier}`));
        const visit = (node: ts.Node) => {
            if (ts.isImportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
                const clause = node.importClause;
                const bindings = clause?.namedBindings;
                const onlyTypes = clause?.isTypeOnly === true || (clause !== undefined && !clause.name && bindings !== undefined
                    && ts.isNamedImports(bindings) && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly));
                add(node.moduleSpecifier.text, onlyTypes);
            }
            if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
                const bindings = node.exportClause;
                const onlyTypes = node.isTypeOnly || (bindings !== undefined && ts.isNamedExports(bindings)
                    && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly));
                add(node.moduleSpecifier.text, onlyTypes);
            }
            if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) add(node.moduleReference.expression.text, node.isTypeOnly);
            if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(ast) === "require") && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) add(node.arguments[0].text);
            if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) add(node.argument.literal.text, true);
            if (ts.isNewExpression(node) && node.expression.getText(ast) === "URL" && node.arguments?.[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith(".") && sourcePattern.test(node.arguments[0].text)) add(node.arguments[0].text);
            ts.forEachChild(node, visit);
        };
        visit(ast);
    }
    const hasRuntimeCode = (path: string): boolean => {
        if (/\.d\.[cm]?ts$/.test(path)) return false;
        if (path.endsWith(".css")) return true;
        const emitted = ts.transpileModule(readFileSync(path, "utf8"), {
            fileName: path,
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
        }).outputText;
        const ast = ts.createSourceFile(path, emitted, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
        return ast.statements.some(statement => !ts.isEmptyStatement(statement)
            && !(ts.isExportDeclaration(statement) && !statement.moduleSpecifier
                && statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)
                && statement.exportClause.elements.length === 0));
    };
    const unreachable = sources.filter(path => !visited.has(path) || (!runtime.has(path) && hasRuntimeCode(path)))
        .map(path => relative(root, path)).sort();
    const staleAllowlist = Object.keys(allowlist).filter(path => !unreachable.includes(path) || !allowlist[path]!.trim()).sort();
    return { roots: [...roots].map(path => relative(root, path)).sort(), unreachable: unreachable.filter(path => !(path in allowlist)), staleAllowlist, errors: [...new Set(errors)].sort() };
}

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { expect, test } from "bun:test";
import ts from "typescript";

const ROOT = join(import.meta.dir, "../..");
const PROVIDER_IDS = [
    "cerebras",
    "deepseek",
    "openai-codex",
    "openrouter",
    "ollama",
    "omlx",
] as const;

/**
 * The direct provider-name branches that remain before the resolver slices.
 * Keep this list intentionally explicit: each later migration should remove
 * an entry, rather than quietly adding another vendor condition to generic
 * code. Provider-specific implementation modules and resource tables are
 * listed separately because their existence is not itself a branch.
 */
const PROVIDER_NAME_BRANCH_FILES = new Set([
    "src/host/runtime.ts",
    "src/model/settings-overlay.ts",
    "src/providers/openrouter.ts",
    "src/providers/provider-sign-in.ts",
]);

const PROVIDER_NAME_BRANCH = new RegExp(
    String.raw`\b(?:provider|config\.provider|model\.provider|this\.profile\.provider)\s*(?:===|!==)\s*["'](?:${PROVIDER_IDS.join("|")})["']`,
);

function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
    });
}

test("provider-name branches are confined to the current migration inventory", () => {
    const matches = sourceFiles(join(ROOT, "src"))
        .concat(sourceFiles(join(ROOT, "clients")))
        .flatMap((path) => {
            const lines = readFileSync(path, "utf8").split("\n");
            return lines.some((line) => PROVIDER_NAME_BRANCH.test(line))
                ? [relative(ROOT, path)]
                : [];
        })
        .sort();

    expect(matches).toEqual([...PROVIDER_NAME_BRANCH_FILES].sort());
});

const MODEL_FAMILY_LITERAL = /(?<![a-z0-9])(?:gpt-|claude-|gemini-|deepseek-v|deepseek-flash|glm-|kimi-|grok-|mimo-|qwen[-\d]|minimax-|muse-|llama-|mistral-)/i;
const MAKER_NAMESPACE_LITERAL = /(?<![a-z0-9])(?:anthropic|google|openai|deepseek|z-ai|moonshotai|x-ai|xiaomi|qwen|minimax|meta-llama|mistralai)\//i;
/** Rewrites model ids saved by older versions, so it has to name them. */
const MODEL_LITERAL_ALLOWED_FILES = new Set(["src/model/pool-migration.ts"]);
/** Names a reasoning block format on the wire, not a model. */
const WIRE_FORMAT_LITERALS = new Set(["anthropic-claude-v1"]);

function literalText(node: ts.Node): string | undefined {
    if (
        ts.isStringLiteral(node)
        || ts.isNoSubstitutionTemplateLiteral(node)
        || ts.isRegularExpressionLiteral(node)
        || ts.isTemplateHead(node)
        || ts.isTemplateMiddle(node)
        || ts.isTemplateTail(node)
    ) {
        return node.text;
    }
    return undefined;
}

function modelLiteralHits(path: string): string[] {
    const source = ts.createSourceFile(
        path,
        readFileSync(join(ROOT, path), "utf8"),
        ts.ScriptTarget.Latest,
        true,
    );
    const hits: string[] = [];
    const visit = (node: ts.Node): void => {
        const text = literalText(node);
        if (text !== undefined && !WIRE_FORMAT_LITERALS.has(text) && (MODEL_FAMILY_LITERAL.test(text) || MAKER_NAMESPACE_LITERAL.test(text))) {
            const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
            hits.push(`${path}:${line}: ${text}`);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return hits;
}

test("model ids and maker namespaces stay out of provider and model literals", () => {
    const hits = ["src/providers", "src/model"]
        .flatMap((directory) => sourceFiles(join(ROOT, directory)))
        .map((path) => relative(ROOT, path))
        .filter((path) => !MODEL_LITERAL_ALLOWED_FILES.has(path))
        .flatMap(modelLiteralHits);

    expect(hits).toEqual([]);
});

test("the migration inventory names every provider-specific source table", () => {
    const expectedSources = [
        "src/config.ts",
        "src/providers/registry.ts",
        "src/providers/executable-contributions.ts",
        "clients/provider-doctor.ts",
        "src/model/refreshable-providers.ts",
        "src/host/runtime.ts",
    ];

    for (const path of expectedSources) {
        expect(existsSync(join(ROOT, path))).toBe(true);
    }
    expect(readFileSync(join(ROOT, "src/providers/configured.ts"), "utf8"))
        .not.toContain("ADAPTERS");
    expect(readFileSync(join(ROOT, "clients/provider-doctor.ts"), "utf8"))
        .not.toContain("BUILT_IN_ENDPOINTS");
    expect(readFileSync(join(ROOT, "src/model/refreshable-providers.ts"), "utf8"))
        .not.toContain("REFRESHABLE_PROVIDERS");
});

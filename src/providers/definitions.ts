import { runtimePath } from "../release/runtime-path.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { envReferenceName } from "../config/env-reference.ts";
import { isUserProviderUrl } from "./endpoint-url.ts";
import { isSafeProviderId } from "./provider-id.ts";

export const PROVIDER_DEFINITION_SCHEMA_VERSION = 1;

export type ProviderAccess = "subscription" | "api_key" | "local";
export type ProviderCredential =
    | "oauth"
    | "api_key"
    | "api_key_optional"
    | "none";
export type ProviderProtocol =
    | "openai-chat"
    | "openai-responses"
    | "anthropic-messages"
    | "contributed";

/** The protocol a save form may send for a shipped provider. */
export type ProviderDeclarationProtocol =
    | "openai-chat"
    | "openai-responses"
    | "anthropic-messages";

export function declarationProtocolFor(
    protocol: ProviderProtocol | undefined,
): ProviderDeclarationProtocol {
    if (protocol === "openai-responses") return "openai-responses";
    if (protocol === "anthropic-messages") return "anthropic-messages";
    return "openai-chat";
}
export type ProviderDiscoveryMode = "models" | "cache" | "none";
export type DiscoveryCredential = "required" | "optional" | "none";

/** Wire dialects a model's tool schema can be rewritten into before it is sent. */
export type ToolSchemaDialect = "google-tool-schema";

export interface ProviderCompatibilityLayers {
    readonly request?: readonly string[];
    readonly response?: readonly string[];
    readonly error?: readonly string[];
    readonly effort?: readonly string[];
    readonly catalog?: readonly string[];
    /** Model namespace (the part of the id before the slash) to the tool-schema dialect its models take. */
    readonly tool_schema?: Readonly<Record<string, ToolSchemaDialect>>;
    /** Model namespaces whose requests carry Anthropic cache markers. */
    readonly cache_markers?: readonly string[];
}

export interface ProviderDiscoveryDefinition {
    readonly mode: ProviderDiscoveryMode;
    readonly path: string;
    readonly credential: DiscoveryCredential;
    readonly baseUrl?: string;
    readonly endpointOverridePath?: string;
}

/** What a machine must be for a recommendation to stand. An unmet requirement drops the provider out of the recommended group rather than hiding it. */
export interface ProviderRequirement {
    readonly os?: string;
    readonly arch?: string;
    readonly memory_gb?: number;
}

/** Why a provider is put in front of a cold user, and how high. */
export interface ProviderRecommendation {
    readonly rank: number;
    readonly reason: string;
    readonly requires?: ProviderRequirement;
}

/** `work` does the job, `lite` only helps a user find their way around. */
export type RecommendedModelRole = "work" | "lite";

export interface RecommendedModel {
    readonly id: string;
    readonly rank: number;
    readonly role: RecommendedModelRole;
    readonly label: string;
    readonly reason: string;
    /** A model this machine cannot run is ranked below the ones it can, never hidden. */
    readonly requires?: ProviderRequirement;
}

/** Which local runtime seam drives this provider. One name per implementation, never a free string, so a definition cannot ask for a binary nothing knows how to run. */
export type ProviderLocalRuntime = "outrider";

/** How Vera asks this provider to reuse a prompt prefix. `key` sends the session key, `breakpoints` marks cache points, `automatic` needs neither. */
export type ProviderCacheMode = "key" | "breakpoints" | "automatic" | "none";
/** Which cache counts the provider reports back in usage. */
export type ProviderCacheUsage = "read" | "write";

export interface ProviderCacheDefinition {
    readonly mode: ProviderCacheMode;
    readonly usage: readonly ProviderCacheUsage[];
    /** A header that carries the session key, for a gateway that pins a session to one backend by it. */
    readonly affinity_header?: string;
}

export const NO_PROVIDER_CACHE: ProviderCacheDefinition = { mode: "none", usage: [] };

export interface ProviderRequestOptionsDefinition {
    readonly behavior: "openrouter-provider-preferences";
    readonly label: string;
    readonly explanation: string;
    readonly documentation_url: string;
}

export interface ProviderDefinition {
    readonly schema_version: typeof PROVIDER_DEFINITION_SCHEMA_VERSION;
    readonly order?: number;
    readonly id: string;
    /** The provider namespace in the shared models.dev data, when it has one. */
    readonly model_source?: string;
    readonly label: string;
    readonly short_label: string;
    /** A short name used where the full provider name would crowd a row; the id supplies one when a definition names none. */
    readonly code?: string;
    readonly access: ProviderAccess;
    readonly credential: ProviderCredential;
    readonly hint?: string;
    readonly env_var?: string;
    readonly protocol: ProviderProtocol;
    readonly behavior_id?: string;
    readonly default_base_url: string;
    readonly fixed_endpoint?: boolean;
    readonly discovery: ProviderDiscoveryDefinition;
    readonly compatibility: ProviderCompatibilityLayers;
    readonly cache: ProviderCacheDefinition;
    readonly request_options?: ProviderRequestOptionsDefinition;
    readonly recommend?: ProviderRecommendation;
    readonly recommend_models?: readonly RecommendedModel[];
    /** The CLI that puts this provider on the machine and brings it up. Only a provider Vera can install itself names one. */
    readonly local_runtime?: ProviderLocalRuntime;
    /** Kept on the first-run list under the recommended ones. Everything else waits to be found. */
    readonly shortlist?: boolean;
    /** What to tell someone whose model list came back empty, in this provider's own terms. */
    readonly no_models?: readonly string[];
}

export interface ProviderDeclaration {
    readonly protocol: ProviderDeclarationProtocol;
    readonly base_url: string;
    readonly credential: "api_key" | "none";
    readonly api_key_env?: string;
    readonly images?: boolean;
    readonly max_tokens?: number;
    readonly thinking?: "adaptive";
    /** Absent takes the protocol's default. */
    readonly cache?: ProviderCacheDefinition;
    readonly label?: string;
    readonly model_source?: string;
}

// An extension that says nothing about caching gets none.
export type ContributedProviderDefinition =
    & Omit<ProviderDefinition, "cache">
    & { readonly cache?: ProviderCacheDefinition };

export interface ProviderResolutionInput {
    readonly providers?: Readonly<Record<string, ProviderDeclaration>>;
    readonly provider_endpoints?: Readonly<Record<string, string>>;
    readonly contributed?: readonly ContributedProviderDefinition[];
}

export interface ResolvedProvider {
    readonly definition: ProviderDefinition;
    readonly id: string;
    readonly baseUrl: string;
    readonly source: "shipped" | "extension" | "profile";
    readonly custom: boolean;
    readonly declaration?: ProviderDeclaration;
}

const DEFINITION_DIRECTORY = runtimePath(join(import.meta.dirname, "definitions"), "src/providers/definitions");
const ALLOWED_LAYERS = new Set([
    "openai-chat",
    "openai-sse",
    "http-status",
    "completion-token-field",
    "thinking-object",
    "enable-thinking-kwargs",
    "openai-reasoning-effort",
    "reasoning-content",
    "cerebras-models",
    "openai-models",
    "capability-gated-thinking",
    "codex-wire",
    "codex-stream",
    "codex-error",
    "openrouter-request-fields",
    "openrouter-stream",
    "openrouter-error",
]);

let shippedDefinitions: readonly ProviderDefinition[] | undefined;
let shippedIds: readonly string[] | undefined;

export function shippedProviderDefinitions(): readonly ProviderDefinition[] {
    return shippedDefinitions ??= readdirSync(DEFINITION_DIRECTORY)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => parseProviderDefinition(
            JSON.parse(readFileSync(join(DEFINITION_DIRECTORY, name), "utf8")),
            `shipped provider ${name}`,
        ))
        .sort((left, right) => (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER));
}

export function shippedProviderIds(): readonly string[] {
    return shippedIds ??= shippedProviderDefinitions().map((definition) => definition.id);
}

export function shippedModelSources(): readonly string[] {
    const sources = new Set<string>();
    for (const definition of shippedProviderDefinitions()) {
        if (definition.model_source !== undefined) sources.add(definition.model_source);
    }
    return [...sources].sort();
}

export function resolveProviders(
    input: ProviderResolutionInput = {},
): readonly ResolvedProvider[] {
    const shipped = shippedProviderDefinitions();
    const byId = new Map<string, ResolvedProvider>();
    for (const definition of shipped) {
        addResolved(byId, {
            definition,
            id: definition.id,
            baseUrl: definition.default_base_url,
            source: "shipped",
            custom: false,
        });
    }
    for (const contributed of input.contributed ?? []) {
        const definition: ProviderDefinition = {
            ...contributed,
            code: contributed.code ?? providerCodeFor(contributed.id),
            cache: contributed.cache ?? NO_PROVIDER_CACHE,
        };
        addResolved(byId, {
            definition,
            id: definition.id,
            baseUrl: definition.default_base_url,
            source: "extension",
            custom: false,
        });
    }
    for (const [id, declaration] of Object.entries(input.providers ?? {})) {
        if (byId.has(id)) {
            throw new Error(`Provider id ${id} is reserved by a shipped provider`);
        }
        const definition = declarationToDefinition(id, declaration);
        addResolved(byId, {
            definition,
            id,
            baseUrl: declaration.base_url,
            source: "profile",
            custom: true,
            declaration,
        });
    }
    for (const [id, endpoint] of Object.entries(input.provider_endpoints ?? {})) {
        const current = byId.get(id);
        if (current === undefined) {
            throw new Error(`Endpoint override names unknown provider ${id}`);
        }
        if (current.definition.fixed_endpoint === true) {
            throw new Error(`Provider ${id} has a fixed endpoint`);
        }
        if (!isUserProviderUrl(endpoint) && envReferenceName(endpoint) === undefined) {
            throw new Error(`Endpoint override for ${id}: unsafe base_url`);
        }
        byId.set(id, { ...current, baseUrl: endpoint });
    }
    return [...byId.values()];
}

export function providerDefinition(
    id: string,
): ProviderDefinition | undefined {
    return shippedProviderDefinitions().find((definition) => definition.id === id);
}

export function isFixedEndpointProvider(id: string): boolean {
    return providerDefinition(id)?.fixed_endpoint === true;
}

function addResolved(
    byId: Map<string, ResolvedProvider>,
    provider: ResolvedProvider,
): void {
    if (byId.has(provider.id)) {
        throw new Error(`Duplicate provider definition ${provider.id}`);
    }
    byId.set(provider.id, provider);
}

function declarationToDefinition(
    id: string,
    declaration: ProviderDeclaration,
): ProviderDefinition {
    return parseProviderDefinition({
        schema_version: 1,
        id,
        ...(declaration.model_source === undefined ? {} : { model_source: declaration.model_source }),
        label: declaration.label ?? id,
        short_label: declaration.label ?? id,
        access: declaration.credential === "none" ? "local" : "api_key",
        credential: declaration.credential,
        hint: declaration.credential === "none"
            ? "configured endpoint, no account"
            : declaration.api_key_env === undefined
                ? "API key"
                : `API key or ${declaration.api_key_env}`,
        ...(declaration.api_key_env === undefined
            ? {}
            : { env_var: declaration.api_key_env }),
        protocol: declaration.protocol,
        default_base_url: declaration.base_url,
        discovery: { mode: "models", path: "/models", credential: declaration.credential === "none" ? "none" : "required" },
        compatibility: { request: ["openai-chat"], response: ["openai-sse"], error: ["http-status"] },
        cache: declaration.cache ?? declaredProviderCacheDefault(declaration.protocol),
    }, `declared provider ${id}`, { userAuthoredBaseUrl: true });
}

export function declaredProviderCacheDefault(
    protocol: ProviderDeclaration["protocol"],
): ProviderCacheDefinition {
    return protocol === "anthropic-messages"
        ? { mode: "breakpoints", usage: ["read", "write"] }
        : { mode: "automatic", usage: ["read"] };
}

export interface ParseProviderDefinitionOptions {
    // The base URL came from the user's own declaration, so any http or https host is allowed.
    readonly userAuthoredBaseUrl?: boolean;
}

export function parseProviderDefinition(
    value: unknown,
    context: string,
    options: ParseProviderDefinitionOptions = {},
): ProviderDefinition {
    if (!isRecord(value)) throw new Error(`${context}: expected an object`);
    const requiredStrings = ["id", "label", "short_label", "default_base_url"];
    for (const key of requiredStrings) {
        if (typeof value[key] !== "string" || value[key].length === 0) {
            throw new Error(`${context}: ${key} must be a non-empty string`);
        }
    }
    if (value.schema_version !== 1) throw new Error(`${context}: unsupported schema_version`);
    if (!isSafeProviderId(value.id as string)) {
        throw new Error(`${context}: id must be a lowercase provider slug`);
    }
    if (!isProviderAccess(value.access) || !isProviderCredential(value.credential)) {
        throw new Error(`${context}: invalid access or credential`);
    }
    if (!isProviderProtocol(value.protocol)) throw new Error(`${context}: invalid protocol`);
    const userAuthored = options.userAuthoredBaseUrl === true;
    const baseUrlAllowed = userAuthored
        ? (url: string) => isUserProviderUrl(url) || envReferenceName(url) !== undefined
        : validProviderUrl;
    if (typeof value.default_base_url !== "string" || !baseUrlAllowed(value.default_base_url)) {
        throw new Error(`${context}: unsafe ${userAuthored ? "base_url" : "default_base_url"}`);
    }
    if (value.fixed_endpoint !== undefined && typeof value.fixed_endpoint !== "boolean") {
        throw new Error(`${context}: fixed_endpoint must be boolean`);
    }
    if (value.protocol === "contributed" && typeof value.behavior_id !== "string") {
        throw new Error(`${context}: contributed protocol requires behavior_id`);
    }
    if (value.protocol !== "contributed" && value.behavior_id !== undefined) {
        throw new Error(`${context}: standard protocol cannot set behavior_id`);
    }
    const modelSource = parseModelSource(value.model_source, context);
    const discovery = parseDiscovery(value.discovery, context);
    const compatibility = parseLayers(value.compatibility, context);
    const code = parseProviderCode(value.code, value.id as string, context);
    const cache = parseCache(value.cache, value.protocol, context);
    const requestOptions = parseRequestOptions(value.request_options, context);
    const recommend = parseRecommendation(value.recommend, context);
    const noModels = parseLines(value.no_models, context);
    const recommendModels = parseRecommendedModels(
        value.recommend_models,
        context,
    );
    if (value.credential === "oauth" && value.protocol !== "contributed") {
        throw new Error(`${context}: oauth requires contributed protocol`);
    }
    if (value.credential === "none" && value.access !== "local") {
        throw new Error(`${context}: credential none requires local access`);
    }
    return {
        schema_version: 1,
        ...(typeof value.order === "number" ? { order: value.order } : {}),
        id: value.id as string,
        ...(modelSource === undefined ? {} : { model_source: modelSource }),
        label: value.label as string,
        short_label: value.short_label as string,
        code,
        access: value.access,
        credential: value.credential,
        ...(typeof value.hint === "string" ? { hint: value.hint } : {}),
        ...(typeof value.env_var === "string" ? { env_var: value.env_var } : {}),
        protocol: value.protocol,
        ...(typeof value.behavior_id === "string" ? { behavior_id: value.behavior_id } : {}),
        default_base_url: value.default_base_url as string,
        ...(value.fixed_endpoint === true ? { fixed_endpoint: true } : {}),
        discovery,
        compatibility,
        cache,
        ...(requestOptions === undefined ? {} : { request_options: requestOptions }),
        ...(recommend === undefined ? {} : { recommend }),
        ...(recommendModels === undefined ? {} : { recommend_models: recommendModels }),
        ...(value.local_runtime === "outrider"
            ? { local_runtime: "outrider" as const }
            : {}),
        ...(value.shortlist === true ? { shortlist: true } : {}),
        ...(noModels === undefined ? {} : { no_models: noModels }),
    };
}

const PROVIDER_CODE_LIMIT = 7;

// A short code stands in for the provider where its name would crowd a row.
function parseProviderCode(
    value: unknown,
    id: string,
    context: string,
): string {
    if (value === undefined) return providerCodeFor(id);
    if (typeof value !== "string" || !/^[a-z]{2,7}$/.test(value)) {
        throw new Error(`${context}: code must be 2 to 7 lowercase letters`);
    }
    return value;
}

// A provider declared in the user's config names no code, so its id supplies
// one: the first letter, then the consonants, which is how the shipped codes
// read (deepseek is dpsk, openrouter is opnrtr).
export function providerCodeFor(id: string): string {
    const letters = id.replace(/[^a-z]/g, "");
    const [first = "", ...rest] = letters;
    const code = first + rest.filter((letter) => !"aeiou".includes(letter)).join("");
    const short = code.length >= 2 ? code : letters.slice(0, 2);
    return short.slice(0, PROVIDER_CODE_LIMIT);
}

function parseModelSource(value: unknown, context: string): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !isSafeProviderId(value)) {
        throw new Error(`${context}: model_source must be a provider namespace`);
    }
    return value;
}

function parseLines(
    value: unknown,
    context: string,
): readonly string[] | undefined {
    if (value === undefined) return undefined;
    if (
        !Array.isArray(value)
        || value.some((line) => typeof line !== "string" || line === "")
    ) {
        throw new Error(`${context}: no_models must be a list of lines`);
    }
    return value as readonly string[];
}

function parseRecommendation(
    value: unknown,
    context: string,
): ProviderRecommendation | undefined {
    if (value === undefined) return undefined;
    if (
        !isRecord(value)
        || typeof value.rank !== "number"
        || typeof value.reason !== "string"
        || value.reason.length === 0
    ) {
        throw new Error(`${context}: invalid recommend definition`);
    }
    const requires = parseRequirement(value.requires, context);
    return {
        rank: value.rank,
        reason: value.reason,
        ...(requires === undefined ? {} : { requires }),
    };
}

function parseRequirement(
    value: unknown,
    context: string,
): ProviderRequirement | undefined {
    if (value === undefined) return undefined;
    if (!isRecord(value)) throw new Error(`${context}: requires must be an object`);
    for (const key of ["os", "arch"]) {
        if (value[key] !== undefined && typeof value[key] !== "string") {
            throw new Error(`${context}: requires.${key} must be a string`);
        }
    }
    if (value.memory_gb !== undefined && typeof value.memory_gb !== "number") {
        throw new Error(`${context}: requires.memory_gb must be a number`);
    }
    return {
        ...(typeof value.os === "string" ? { os: value.os } : {}),
        ...(typeof value.arch === "string" ? { arch: value.arch } : {}),
        ...(typeof value.memory_gb === "number" ? { memory_gb: value.memory_gb } : {}),
    };
}

function parseRecommendedModels(
    value: unknown,
    context: string,
): readonly RecommendedModel[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) {
        throw new Error(`${context}: recommend_models must be an array`);
    }
    return value.map((entry) => {
        if (
            !isRecord(entry)
            || typeof entry.id !== "string" || entry.id.length === 0
            || typeof entry.rank !== "number"
            || (entry.role !== "work" && entry.role !== "lite")
            || typeof entry.label !== "string" || entry.label.length === 0
            || typeof entry.reason !== "string" || entry.reason.length === 0
        ) {
            throw new Error(`${context}: invalid recommend_models entry`);
        }
        const requires = parseRequirement(entry.requires, context);
        return {
            id: entry.id,
            rank: entry.rank,
            role: entry.role,
            label: entry.label,
            reason: entry.reason,
            ...(requires === undefined ? {} : { requires }),
        };
    });
}

function parseRequestOptions(
    value: unknown,
    context: string,
): ProviderRequestOptionsDefinition | undefined {
    if (value === undefined) return undefined;
    if (
        !isRecord(value)
        || value.behavior !== "openrouter-provider-preferences"
        || typeof value.label !== "string"
        || value.label.length === 0
        || typeof value.explanation !== "string"
        || value.explanation.length === 0
        || typeof value.documentation_url !== "string"
        || !validProviderUrl(value.documentation_url)
    ) {
        throw new Error(`${context}: invalid request_options definition`);
    }
    return {
        behavior: value.behavior,
        label: value.label,
        explanation: value.explanation,
        documentation_url: value.documentation_url,
    };
}

function parseDiscovery(value: unknown, context: string): ProviderDiscoveryDefinition {
    if (!isRecord(value) || !isDiscoveryMode(value.mode) || typeof value.path !== "string" || !value.path.startsWith("/")) {
        throw new Error(`${context}: invalid discovery definition`);
    }
    if (!isDiscoveryCredential(value.credential)) throw new Error(`${context}: invalid discovery credential`);
    if (value.base_url !== undefined && !validProviderUrl(value.base_url)) {
        throw new Error(`${context}: unsafe discovery base_url`);
    }
    if (
        value.endpoint_override_path !== undefined
        && (
            typeof value.endpoint_override_path !== "string"
            || !value.endpoint_override_path.startsWith("/")
        )
    ) {
        throw new Error(`${context}: invalid discovery endpoint_override_path`);
    }
    return {
        mode: value.mode,
        path: value.path,
        credential: value.credential,
        ...(value.base_url === undefined ? {} : { baseUrl: value.base_url }),
        ...(value.endpoint_override_path === undefined
            ? {}
            : { endpointOverridePath: value.endpoint_override_path }),
    };
}

const TOOL_SCHEMA_DIALECTS: ReadonlySet<string> = new Set<ToolSchemaDialect>(["google-tool-schema"]);
const MODEL_NAMESPACE = /^[a-z0-9][a-z0-9._-]*$/;

function parseLayers(value: unknown, context: string): ProviderCompatibilityLayers {
    if (!isRecord(value)) throw new Error(`${context}: compatibility must be an object`);
    const result: Record<string, unknown> = {};
    for (const key of ["request", "response", "error", "effort", "catalog"]) {
        const layers = value[key];
        if (layers === undefined) continue;
        if (!Array.isArray(layers) || !layers.every((layer) => typeof layer === "string" && ALLOWED_LAYERS.has(layer))) {
            throw new Error(`${context}: unknown compatibility layer in ${key}`);
        }
        result[key] = layers;
    }
    if (value.tool_schema !== undefined) {
        result.tool_schema = parseToolSchemas(value.tool_schema, context);
    }
    if (value.cache_markers !== undefined) {
        if (!Array.isArray(value.cache_markers)) {
            throw new Error(`${context}: cache_markers must be a list of model namespaces`);
        }
        result.cache_markers = value.cache_markers.map((namespace) => parseNamespace(namespace, context));
    }
    return result as ProviderCompatibilityLayers;
}

function parseToolSchemas(
    value: unknown,
    context: string,
): Readonly<Record<string, ToolSchemaDialect>> {
    if (!isRecord(value)) throw new Error(`${context}: tool_schema must map namespaces to a dialect`);
    const result: Record<string, ToolSchemaDialect> = {};
    for (const [namespace, dialect] of Object.entries(value)) {
        if (typeof dialect !== "string" || !TOOL_SCHEMA_DIALECTS.has(dialect)) {
            throw new Error(`${context}: unknown tool_schema dialect for ${namespace}`);
        }
        result[parseNamespace(namespace, context)] = dialect as ToolSchemaDialect;
    }
    return result;
}

function parseNamespace(value: unknown, context: string): string {
    if (typeof value !== "string" || !MODEL_NAMESPACE.test(value)) {
        throw new Error(`${context}: model namespace must be a lowercase name without a slash`);
    }
    return value;
}

const CACHE_MODES_BY_PROTOCOL: Readonly<Record<ProviderProtocol, readonly ProviderCacheMode[]>> = {
    "openai-chat": ["key", "automatic", "none"],
    "openai-responses": ["automatic", "none"],
    "anthropic-messages": ["breakpoints", "none"],
    contributed: ["key", "breakpoints", "automatic", "none"],
};

export function parseCache(
    value: unknown,
    protocol: ProviderProtocol,
    context: string,
): ProviderCacheDefinition {
    if (!isRecord(value)) {
        throw new Error(`${context}: cache is required; say how the provider caches prompts, or mode none`);
    }
    if (!isCacheMode(value.mode)) throw new Error(`${context}: invalid cache mode`);
    if (!CACHE_MODES_BY_PROTOCOL[protocol].includes(value.mode)) {
        throw new Error(`${context}: cache mode ${value.mode} does not fit protocol ${protocol}`);
    }
    if (
        !Array.isArray(value.usage)
        || !value.usage.every(isCacheUsage)
        || new Set(value.usage).size !== value.usage.length
    ) {
        throw new Error(`${context}: cache usage must list read and/or write once each`);
    }
    if (value.mode === "none" && (value.usage.length > 0 || value.affinity_header !== undefined)) {
        throw new Error(`${context}: cache mode none cannot report usage or set affinity_header`);
    }
    if (
        value.affinity_header !== undefined
        && (typeof value.affinity_header !== "string" || !/^[A-Za-z0-9-]+$/.test(value.affinity_header))
    ) {
        throw new Error(`${context}: cache affinity_header must be a header name`);
    }
    return {
        mode: value.mode,
        usage: value.usage as readonly ProviderCacheUsage[],
        ...(typeof value.affinity_header === "string"
            ? { affinity_header: value.affinity_header }
            : {}),
    };
}

function validProviderUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === "https:"
            || (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost"));
    } catch {
        return false;
    }
}

function isRecord(value: unknown): value is Record<string, any> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isProviderAccess(value: unknown): value is ProviderAccess {
    return value === "subscription" || value === "api_key" || value === "local";
}
function isProviderCredential(value: unknown): value is ProviderCredential {
    return value === "oauth" || value === "api_key" || value === "api_key_optional" || value === "none";
}
function isProviderProtocol(value: unknown): value is ProviderProtocol {
    return value === "openai-chat"
        || value === "openai-responses"
        || value === "anthropic-messages"
        || value === "contributed";
}
function isCacheMode(value: unknown): value is ProviderCacheMode {
    return value === "key" || value === "breakpoints" || value === "automatic" || value === "none";
}
function isCacheUsage(value: unknown): value is ProviderCacheUsage {
    return value === "read" || value === "write";
}
function isDiscoveryMode(value: unknown): value is ProviderDiscoveryMode {
    return value === "models" || value === "cache" || value === "none";
}
function isDiscoveryCredential(value: unknown): value is DiscoveryCredential {
    return value === "required" || value === "optional" || value === "none";
}

export type ModelReasoningOption =
    | { readonly type: "effort"; readonly values: readonly string[] }
    | { readonly type: "toggle" };

export interface ModelLimits {
    readonly context?: number;
    readonly input?: number;
    readonly output?: number;
}

export interface PriceEntry {
    readonly input: number;
    readonly output: number;
    readonly cache_read?: number;
    readonly cache_write?: number;
    readonly tiers?: readonly PriceTier[];
}

export interface PriceTier extends PriceEntry {
    readonly tier: { readonly type: "context"; readonly size: number };
}

export interface ModelDetails {
    readonly input?: number;
    readonly output?: number;
    readonly cache_read?: number;
    readonly cache_write?: number;
    readonly tiers?: readonly PriceTier[];
    readonly name?: string;
    readonly reasoning_options?: readonly ModelReasoningOption[];
    readonly limits?: ModelLimits;
    readonly input_modalities?: readonly string[];
    readonly output_modalities?: readonly string[];
    readonly reasoning_field?: ModelReasoningField;
    readonly tool_call?: boolean;
}

export type ModelReasoningField = "reasoning_content" | "reasoning_details";

export type ModelPriceProviders = Readonly<
    Record<string, Readonly<Record<string, ModelDetails>>>
>;

export const MAX_MODEL_DOCUMENT_BYTES = 16 * 1024 * 1024;
export const MAX_MODEL_DETAILS_BYTES = 16 * 1024 * 1024;

interface DetailFields {
    readonly name?: string;
    readonly reasoning_options?: readonly ModelReasoningOption[];
    readonly limits?: ModelLimits;
    readonly input_modalities?: readonly string[];
    readonly output_modalities?: readonly string[];
    readonly reasoning_field?: ModelReasoningField;
    readonly tool_call?: boolean;
}

const MAX_REASONING_OPTIONS = 32;
const MAX_EFFORT_VALUES = 64;
const MAX_MODALITIES = 32;
const MAX_LABEL_LENGTH = 64;
const MAX_MODEL_NAME_LENGTH = 200;

export function projectModelDetails(
    body: unknown,
    sources: readonly string[],
): ModelPriceProviders | undefined {
    const root = asRecord(body);
    if (root === undefined) return undefined;
    const providers: [string, Record<string, ModelDetails>][] = [];
    for (const source of sources) {
        if (!Object.hasOwn(root, source)) continue;
        const models = asRecord(asRecord(root[source])?.models);
        if (models === undefined) continue;
        const entries: [string, ModelDetails][] = [];
        for (const [id, raw] of Object.entries(models)) {
            const model = asRecord(raw);
            if (model === undefined) continue;
            const entry = projectSourceEntry(model);
            if (entry !== undefined) entries.push([id, entry]);
        }
        if (entries.length > 0) providers.push([source, Object.fromEntries(entries)]);
    }
    return providers.length === 0 ? undefined : Object.fromEntries(providers);
}

export function parseStoredModelProviders(
    value: unknown,
    sources: readonly string[],
): ModelPriceProviders | undefined {
    const record = asRecord(value);
    if (record === undefined) return undefined;
    const providers: [string, Record<string, ModelDetails>][] = [];
    for (const source of sources) {
        if (!Object.hasOwn(record, source)) continue;
        const models = asRecord(record[source]);
        if (models === undefined) continue;
        const entries: [string, ModelDetails][] = [];
        for (const [id, raw] of Object.entries(models)) {
            const entry = parseStoredModelDetails(raw);
            if (entry !== undefined) entries.push([id, entry]);
        }
        if (entries.length > 0) providers.push([source, Object.fromEntries(entries)]);
    }
    return providers.length === 0 ? undefined : Object.fromEntries(providers);
}

function projectSourceEntry(model: Record<string, unknown>): ModelDetails | undefined {
    const cost = asRecord(model.cost);
    const pricing = cost === undefined ? undefined : priceOf(cost);
    const modalities = asRecord(model.modalities);
    const details = detailFields({
        name: model.name,
        reasoning_options: model.reasoning_options,
        limits: asRecord(model.limit),
        input_modalities: modalities?.input,
        output_modalities: modalities?.output,
        reasoning_field: interleavedField(model.interleaved),
        tool_call: model.tool_call,
    });
    if (pricing === undefined && details === undefined) return undefined;
    return { ...(pricing ?? {}), ...(details ?? {}) };
}

function parseStoredModelDetails(value: unknown): ModelDetails | undefined {
    const entry = asRecord(value);
    if (entry === undefined) return undefined;
    const pricing = priceOf(entry);
    const details = detailFields({
        name: entry.name,
        reasoning_options: entry.reasoning_options,
        limits: asRecord(entry.limits),
        input_modalities: entry.input_modalities,
        output_modalities: entry.output_modalities,
        reasoning_field: entry.reasoning_field,
        tool_call: entry.tool_call,
    });
    if (pricing === undefined && details === undefined) return undefined;
    return { ...(pricing ?? {}), ...(details ?? {}) };
}

function detailFields(input: {
    readonly name: unknown;
    readonly reasoning_options: unknown;
    readonly limits: Record<string, unknown> | undefined;
    readonly input_modalities: unknown;
    readonly output_modalities: unknown;
    readonly reasoning_field: unknown;
    readonly tool_call: unknown;
}): DetailFields | undefined {
    const name = parseName(input.name);
    const reasoningOptions = parseReasoningOptions(input.reasoning_options);
    const limits = parseLimits(input.limits);
    const inputModalities = parseModalities(input.input_modalities);
    const outputModalities = parseModalities(input.output_modalities);
    const reasoningField = parseReasoningField(input.reasoning_field);
    const toolCall = typeof input.tool_call === "boolean" ? input.tool_call : undefined;
    if (
        name === undefined
        && reasoningOptions === undefined
        && limits === undefined
        && inputModalities === undefined
        && outputModalities === undefined
        && reasoningField === undefined
        && toolCall === undefined
    ) {
        return undefined;
    }
    return {
        ...(name === undefined ? {} : { name }),
        ...(reasoningOptions === undefined ? {} : { reasoning_options: reasoningOptions }),
        ...(limits === undefined ? {} : { limits }),
        ...(inputModalities === undefined ? {} : { input_modalities: inputModalities }),
        ...(outputModalities === undefined ? {} : { output_modalities: outputModalities }),
        ...(reasoningField === undefined ? {} : { reasoning_field: reasoningField }),
        ...(toolCall === undefined ? {} : { tool_call: toolCall }),
    };
}

function parseName(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
    if (cleaned.length === 0) return undefined;
    const capped = cleaned.slice(0, MAX_MODEL_NAME_LENGTH).trim();
    return capped.length === 0 ? undefined : capped;
}

function priceOf(record: Record<string, unknown>): PriceEntry | undefined {
    const rates = parseRates(record);
    if (rates === undefined) return undefined;
    const tiers = parseTiers(record.tiers);
    return tiers.length === 0 ? rates : { ...rates, tiers };
}

function parseReasoningOptions(value: unknown): ModelReasoningOption[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const options: ModelReasoningOption[] = [];
    for (const raw of value.slice(0, MAX_REASONING_OPTIONS)) {
        const option = asRecord(raw);
        if (option === undefined) continue;
        if (option.type === "toggle") {
            options.push({ type: "toggle" });
            continue;
        }
        if (option.type !== "effort" || !Array.isArray(option.values)) continue;
        const values = labels(option.values, MAX_EFFORT_VALUES);
        if (values !== undefined) options.push({ type: "effort", values });
    }
    return options.length === 0 ? undefined : options;
}

function parseLimits(value: Record<string, unknown> | undefined): ModelLimits | undefined {
    if (value === undefined) return undefined;
    const context = tokenCount(value.context);
    const input = tokenCount(value.input);
    const output = tokenCount(value.output);
    if (context === undefined && input === undefined && output === undefined) return undefined;
    return {
        ...(context === undefined ? {} : { context }),
        ...(input === undefined ? {} : { input }),
        ...(output === undefined ? {} : { output }),
    };
}

function parseModalities(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const modalities = labels(value, MAX_MODALITIES);
    return modalities === undefined ? undefined : [...modalities];
}

/** models.dev marks interleaved reasoning as `true` or as an object naming the field. */
function interleavedField(value: unknown): ModelReasoningField | undefined {
    const record = asRecord(value);
    return record === undefined ? undefined : parseReasoningField(record.field);
}

function parseReasoningField(value: unknown): ModelReasoningField | undefined {
    return value === "reasoning_content" || value === "reasoning_details" ? value : undefined;
}

function labels(value: readonly unknown[], limit: number): string[] | undefined {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of value.slice(0, limit)) {
        if (
            typeof item !== "string"
            || item.length === 0
            || item.length > MAX_LABEL_LENGTH
            || seen.has(item)
        ) {
            continue;
        }
        seen.add(item);
        result.push(item);
    }
    return result.length === 0 ? undefined : result;
}

function tokenCount(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value > 0
        ? value
        : undefined;
}

function parseTiers(value: unknown): PriceTier[] {
    if (!Array.isArray(value)) return [];
    const tiers: PriceTier[] = [];
    for (const item of value) {
        const tier = asRecord(item);
        const bound = asRecord(tier?.tier);
        if (tier === undefined || bound === undefined || bound.type !== "context") continue;
        const size = bound.size;
        if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) continue;
        const rates = parseRates(tier);
        if (rates === undefined) continue;
        tiers.push({ ...rates, tier: { type: "context", size } });
    }
    return tiers.sort((left, right) => left.tier.size - right.tier.size);
}

function parseRates(record: Record<string, unknown>): PriceEntry | undefined {
    const input = rate(record.input);
    const output = rate(record.output);
    if (input === undefined || output === undefined) return undefined;
    const cacheRead = rate(record.cache_read);
    const cacheWrite = rate(record.cache_write);
    return {
        input,
        output,
        ...(cacheRead === undefined ? {} : { cache_read: cacheRead }),
        ...(cacheWrite === undefined ? {} : { cache_write: cacheWrite }),
    };
}

function rate(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

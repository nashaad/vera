export type OutputSchema = Readonly<Record<string, unknown>>;

export type OutputResult =
    | { readonly output: unknown }
    | { readonly outputError: string };

export const MAX_OUTPUT_SCHEMA_BYTES = 64 * 1_024;
const MAX_SCHEMA_DEPTH = 64;
const MAX_VALUE_DEPTH = 256;
/** One turn's check runs on the host thread, so its work is bounded. */
const MAX_CHECK_STEPS = 200_000;
const MAX_PATH_CHARACTERS = 200;

const TYPES: readonly unknown[] = ["object", "array", "string", "number", "integer", "boolean", "null"];
const ANNOTATIONS = new Set([
    "$schema", "$comment", "title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly", "format",
]);
const DEFINITION_KEYWORDS: readonly string[] = ["$defs", "definitions"];
const COUNT_KEYWORDS = new Set(["minItems", "maxItems", "minLength", "maxLength"]);
const NUMBER_KEYWORDS = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]);
const COMBINATORS = new Set(["allOf", "anyOf", "oneOf"]);

/** Says why the host cannot check a schema, or returns undefined when it can. */
export function outputSchemaProblem(schema: OutputSchema): string | undefined {
    if (nestedDeeperThan(schema, MAX_VALUE_DEPTH)) return `the schema is nested more than ${MAX_SCHEMA_DEPTH} levels deep`;
    if (Buffer.byteLength(JSON.stringify(schema)) > MAX_OUTPUT_SCHEMA_BYTES) {
        return `the schema is larger than ${MAX_OUTPUT_SCHEMA_BYTES} bytes`;
    }
    return schemaProblem(schema, schema, "#", 0);
}

function schemaProblem(schema: unknown, root: OutputSchema, at: string, depth: number): string | undefined {
    if (typeof schema === "boolean") return undefined;
    if (!isRecord(schema)) return `${shortPath(at)} must be an object or a boolean`;
    if (depth > MAX_SCHEMA_DEPTH) return `the schema is nested more than ${MAX_SCHEMA_DEPTH} levels deep`;
    for (const [keyword, value] of Object.entries(schema)) {
        const here = `${at}/${keyword}`;
        const problem = keywordProblem(keyword, value, root, here, depth);
        if (problem !== undefined) return problem;
    }
    return undefined;
}

function keywordProblem(
    keyword: string,
    value: unknown,
    root: OutputSchema,
    at: string,
    depth: number,
): string | undefined {
    if (ANNOTATIONS.has(keyword) || keyword === "const") return undefined;
    if (keyword === "properties" || DEFINITION_KEYWORDS.includes(keyword)) {
        if (!isRecord(value)) return `${shortPath(at)} must be an object`;
        for (const [name, child] of Object.entries(value)) {
            const problem = schemaProblem(child, root, `${at}/${name}`, depth + 1);
            if (problem !== undefined) return problem;
        }
        return undefined;
    }
    if (COMBINATORS.has(keyword)) {
        if (!Array.isArray(value) || value.length === 0) return `${shortPath(at)} must be a list of schemas`;
        for (const [index, child] of value.entries()) {
            const problem = schemaProblem(child, root, `${at}/${index}`, depth + 1);
            if (problem !== undefined) return problem;
        }
        return undefined;
    }
    if (keyword === "items" || keyword === "additionalProperties") {
        return schemaProblem(value, root, at, depth + 1);
    }
    if (keyword === "type") {
        const types = Array.isArray(value) ? value : [value];
        return types.length > 0 && types.every((type) => TYPES.includes(type))
            ? undefined
            : `${shortPath(at)} must name JSON types`;
    }
    if (keyword === "required") {
        return Array.isArray(value) && value.every((name) => typeof name === "string")
            ? undefined
            : `${shortPath(at)} must be a list of names`;
    }
    if (keyword === "enum") {
        return Array.isArray(value) && value.length > 0 ? undefined : `${shortPath(at)} must be a list of values`;
    }
    if (COUNT_KEYWORDS.has(keyword)) {
        return Number.isSafeInteger(value) && (value as number) >= 0
            ? undefined
            : `${shortPath(at)} must be a whole number of 0 or more`;
    }
    if (NUMBER_KEYWORDS.has(keyword)) {
        return typeof value === "number" ? undefined : `${shortPath(at)} must be a number`;
    }
    if (keyword === "$ref") {
        return typeof value === "string" && resolveRef(root, value) !== undefined
            ? undefined
            : `${shortPath(at)} must be "#" or name a schema under #/$defs or #/definitions`;
    }
    return `${shortPath(at)} is not a supported keyword`;
}

/** Reads the JSON in a turn's final text and checks it against a schema `outputSchemaProblem` passed. */
export function readOutput(schema: OutputSchema, finalText: string | undefined): OutputResult {
    if (finalText === undefined) return { outputError: "the turn ended without text" };
    const parsed = jsonIn(finalText);
    if (parsed === undefined) return { outputError: "the final text has no JSON value" };
    if (nestedDeeperThan(parsed.value, MAX_VALUE_DEPTH)) {
        return { outputError: `the output is nested more than ${MAX_VALUE_DEPTH} levels deep` };
    }
    try {
        const mismatch = new OutputCheck(schema).mismatch(schema, parsed.value, "output", 0);
        return mismatch === undefined ? { output: parsed.value } : { outputError: mismatch };
    } catch (error) {
        if (error instanceof OutputCheckLimitError) return { outputError: error.message };
        throw error;
    }
}

/**
 * The text is the JSON value, or ends with it: in a closing code fence, or from the first line
 * that opens an object or a list. Each form is tried once, so the cost stays linear in the text.
 */
function jsonIn(text: string): { readonly value: unknown } | undefined {
    const trimmed = text.trim();
    const whole = parsedJson(trimmed);
    if (whole !== undefined) return whole;
    if (trimmed.endsWith("\n```")) {
        const body = trimmed.slice(0, -4);
        const fence = body.lastIndexOf("\n```") + 1;
        const firstLineEnd = body.indexOf("\n", fence);
        if (body.startsWith("```", fence) && firstLineEnd >= 0) return parsedJson(body.slice(firstLineEnd + 1));
        return undefined;
    }
    const start = trimmed.search(/^[{[]/m);
    return start < 0 ? undefined : parsedJson(trimmed.slice(start));
}

/** JSON.parse accepts nesting that JSON.stringify and structuredClone cannot copy. */
function nestedDeeperThan(value: unknown, levels: number): boolean {
    if (typeof value !== "object" || value === null) return false;
    if (levels === 0) return true;
    return Object.values(value).some((child) => nestedDeeperThan(child, levels - 1));
}

function parsedJson(text: string): { readonly value: unknown } | undefined {
    try {
        return { value: JSON.parse(text) as unknown };
    } catch {
        return undefined;
    }
}

class OutputCheckLimitError extends Error {}

class OutputCheck {
    private steps = 0;

    constructor(private readonly root: OutputSchema) {}

    /** Returns the first mismatch found, or undefined when the value fits. */
    mismatch(schema: unknown, value: unknown, at: string, depth: number): string | undefined {
        this.step(depth);
        if (schema === true) return undefined;
        if (!isRecord(schema)) return `${shortPath(at)} is not allowed`;
        if (typeof schema.$ref === "string") {
            const found = this.mismatch(resolveRef(this.root, schema.$ref), value, at, depth + 1);
            if (found !== undefined) return found;
        }
        return this.typeMismatch(schema, value, at)
            ?? this.valueMismatch(schema, value, at, depth)
            ?? this.combinatorMismatch(schema, value, at, depth)
            ?? (typeof value === "string" ? this.stringMismatch(schema, value, at) : undefined)
            ?? (typeof value === "number" ? numberMismatch(schema, value, at) : undefined)
            ?? (Array.isArray(value) ? this.listMismatch(schema, value, at, depth) : undefined)
            ?? (isRecord(value) ? this.objectMismatch(schema, value, at, depth) : undefined);
    }

    private step(depth: number): void {
        this.steps += 1;
        if (this.steps > MAX_CHECK_STEPS) throw new OutputCheckLimitError("the output is too large to check against its schema");
        if (depth > MAX_VALUE_DEPTH) throw new OutputCheckLimitError("the output is nested too deeply to check against its schema");
    }

    private typeMismatch(schema: OutputSchema, value: unknown, at: string): string | undefined {
        if (schema.type === undefined) return undefined;
        const types = (Array.isArray(schema.type) ? schema.type : [schema.type]) as string[];
        const actual = jsonType(value);
        const fits = types.some((type) => type === actual || (type === "integer" && Number.isInteger(value)));
        return fits ? undefined : `${shortPath(at)} must be ${types.join(" or ")}, not ${actual}`;
    }

    private valueMismatch(schema: OutputSchema, value: unknown, at: string, depth: number): string | undefined {
        if (Object.hasOwn(schema, "const") && !this.equal(schema.const, value, depth)) {
            return `${shortPath(at)} is not the required value`;
        }
        if (Array.isArray(schema.enum) && !schema.enum.some((entry) => this.equal(entry, value, depth))) {
            return `${shortPath(at)} is not one of the allowed values`;
        }
        return undefined;
    }

    private combinatorMismatch(schema: OutputSchema, value: unknown, at: string, depth: number): string | undefined {
        for (const child of (schema.allOf ?? []) as unknown[]) {
            const found = this.mismatch(child, value, at, depth + 1);
            if (found !== undefined) return found;
        }
        if (Array.isArray(schema.anyOf)
            && !schema.anyOf.some((child) => this.mismatch(child, value, at, depth + 1) === undefined)) {
            return `${shortPath(at)} matches none of the allowed schemas`;
        }
        if (Array.isArray(schema.oneOf)) {
            const matches = schema.oneOf.filter((child) => this.mismatch(child, value, at, depth + 1) === undefined).length;
            if (matches !== 1) return `${shortPath(at)} matches ${matches} of the allowed schemas, not exactly one`;
        }
        return undefined;
    }

    private stringMismatch(schema: OutputSchema, value: string, at: string): string | undefined {
        if (schema.minLength === undefined && schema.maxLength === undefined) return undefined;
        let length = 0;
        for (let index = 0; index < value.length; index += 1) {
            if (index % 64 === 0) this.step(0);
            if (value.codePointAt(index)! > 0xffff) index += 1;
            length += 1;
        }
        if (typeof schema.minLength === "number" && length < schema.minLength) {
            return `${shortPath(at)} is shorter than ${schema.minLength} characters`;
        }
        return typeof schema.maxLength === "number" && length > schema.maxLength
            ? `${shortPath(at)} is longer than ${schema.maxLength} characters`
            : undefined;
    }

    private listMismatch(schema: OutputSchema, value: readonly unknown[], at: string, depth: number): string | undefined {
        if (typeof schema.minItems === "number" && value.length < schema.minItems) {
            return `${shortPath(at)} has fewer than ${schema.minItems} items`;
        }
        if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
            return `${shortPath(at)} has more than ${schema.maxItems} items`;
        }
        if (schema.items === undefined) return undefined;
        for (const [index, item] of value.entries()) {
            const found = this.mismatch(schema.items, item, `${at}[${index}]`, depth + 1);
            if (found !== undefined) return found;
        }
        return undefined;
    }

    private objectMismatch(schema: OutputSchema, value: OutputSchema, at: string, depth: number): string | undefined {
        for (const name of (schema.required ?? []) as string[]) {
            this.step(depth);
            if (!Object.hasOwn(value, name)) return `${shortPath(`${at}.${name}`)} is missing`;
        }
        const properties = (schema.properties ?? {}) as OutputSchema;
        for (const [name, child] of Object.entries(value)) {
            const known = Object.hasOwn(properties, name);
            if (!known && schema.additionalProperties === undefined) {
                this.step(depth);
                continue;
            }
            const found = this.mismatch(known ? properties[name] : schema.additionalProperties, child, `${at}.${name}`, depth + 1);
            if (found !== undefined) return found;
        }
        return undefined;
    }

    private equal(left: unknown, right: unknown, depth: number): boolean {
        this.step(depth);
        if (left === right) return true;
        if (Array.isArray(left)) {
            return Array.isArray(right)
                && left.length === right.length
                && left.every((item, index) => this.equal(item, right[index], depth + 1));
        }
        if (!isRecord(left) || !isRecord(right)) return false;
        const names = Object.keys(left);
        return names.length === Object.keys(right).length
            && names.every((name) => Object.hasOwn(right, name) && this.equal(left[name], right[name], depth + 1));
    }
}

function numberMismatch(schema: OutputSchema, value: number, at: string): string | undefined {
    if (typeof schema.minimum === "number" && value < schema.minimum) return `${shortPath(at)} is less than ${schema.minimum}`;
    if (typeof schema.maximum === "number" && value > schema.maximum) return `${shortPath(at)} is more than ${schema.maximum}`;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
        return `${shortPath(at)} must be more than ${schema.exclusiveMinimum}`;
    }
    return typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum
        ? `${shortPath(at)} must be less than ${schema.exclusiveMaximum}`
        : undefined;
}

function resolveRef(root: OutputSchema, ref: string): unknown {
    if (ref === "#") return root;
    for (const keyword of DEFINITION_KEYWORDS) {
        const prefix = `#/${keyword}/`;
        if (!ref.startsWith(prefix)) continue;
        const name = ref.slice(prefix.length).replaceAll("~1", "/").replaceAll("~0", "~");
        const definitions = root[keyword];
        return isRecord(definitions) && Object.hasOwn(definitions, name) ? definitions[name] : undefined;
    }
    return undefined;
}

function jsonType(value: unknown): string {
    if (value === null) return "null";
    return Array.isArray(value) ? "array" : typeof value;
}

/** Property names come from the model, so a path is cut before it reaches a message. */
function shortPath(path: string): string {
    return path.length <= MAX_PATH_CHARACTERS ? path : `${path.slice(0, MAX_PATH_CHARACTERS)}...`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

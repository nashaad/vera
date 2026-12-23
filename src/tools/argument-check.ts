/**
 * A shallow check of a tool call's arguments against the tool's input schema.
 * It only refuses what is certain; anything it cannot judge is let through.
 * The reasons are read by the model and are fixed wording.
 */

const TYPE_FITS: Readonly<Record<string, (value: unknown) => boolean>> = {
    string: (value) => typeof value === "string",
    number: (value) => typeof value === "number",
    integer: (value) => Number.isInteger(value),
    boolean: (value) => typeof value === "boolean",
    array: (value) => Array.isArray(value),
    object: isObject,
};

// Any of these can widen what the declared type allows.
const UNSURE_KEYWORDS = ["anyOf", "oneOf", "allOf", "not", "$ref", "nullable", "if"];

/** The first reason the arguments do not fit, or undefined. */
export function argumentsProblem(
    schema: Readonly<Record<string, unknown>>,
    args: unknown,
): string | undefined {
    if (!isObject(args)) return "arguments must be an object";
    const required = requiredNames(schema);
    const missing = required.filter((name) => !Object.hasOwn(args, name));
    if (missing.length > 0) return `missing ${missing.join(", ")}`;
    const properties = isObject(schema.properties) ? schema.properties : {};
    for (const [name, value] of Object.entries(args)) {
        if (!Object.hasOwn(properties, name)) continue;
        // A null optional argument is left for the tool to judge.
        if (value === null && !required.includes(name)) continue;
        const types = declaredTypes(properties[name]);
        if (types !== undefined && !types.some((type) => TYPE_FITS[type]!(value))) {
            return `${name} must be ${types.join(" or ")}`;
        }
    }
    return undefined;
}

const WHOLE_NUMBER = /^-?(0|[1-9]\d*)$/;
const DECIMAL_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;
// A number with more digits than this can change when it is read.
const EXACT_DIGITS = 15;

/**
 * The arguments with each number or boolean that was sent as text turned into
 * its declared type. Text that is not exactly such a value is left as it is.
 */
export function withDeclaredTypes(
    schema: Readonly<Record<string, unknown>>,
    args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
    const properties = isObject(schema.properties) ? schema.properties : {};
    return Object.fromEntries(Object.entries(args).map(([name, value]) => {
        const types = Object.hasOwn(properties, name) ? declaredTypes(properties[name]) : undefined;
        return [name, typeof value === "string" && types !== undefined ? fromText(value, types) : value];
    }));
}

function fromText(text: string, types: readonly string[]): unknown {
    if (types.includes("string")) return text;
    if (types.includes("boolean") && (text === "true" || text === "false")) return text === "true";
    const exact = text.replace(/\D/g, "").length <= EXACT_DIGITS;
    const isNumber = (types.includes("integer") && WHOLE_NUMBER.test(text))
        || (types.includes("number") && DECIMAL_NUMBER.test(text));
    return exact && isNumber ? Number(text) : text;
}

function requiredNames(schema: Readonly<Record<string, unknown>>): readonly string[] {
    const required = schema.required;
    return Array.isArray(required) ? required.filter((name) => typeof name === "string") : [];
}

/** The property's types when all of them are simple ones, otherwise undefined. */
function declaredTypes(property: unknown): readonly string[] | undefined {
    if (!isObject(property) || UNSURE_KEYWORDS.some((key) => Object.hasOwn(property, key))) return undefined;
    const types = Array.isArray(property.type) ? property.type : [property.type];
    const simple = types.every((type) => typeof type === "string" && Object.hasOwn(TYPE_FITS, type));
    return types.length > 0 && simple ? types as string[] : undefined;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

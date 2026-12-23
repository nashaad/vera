/**
 * Turns values that were sent as text into the types a tool's input schema
 * declares. Text that is not exactly such a value is left as it is, and so is
 * anything under a schema that cannot be judged.
 */

type Schema = Readonly<Record<string, unknown>>;

// Any of these can change what the declared type allows.
const UNSURE_KEYWORDS = ["allOf", "not", "$ref", "if"];

const WHOLE_NUMBER = /^-?(0|[1-9]\d*)$/;
const DECIMAL_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;
// A number with more than 15 digits can change when it is read.
const LONG_NUMBER = /\d[\d.]{15,}/;
const QUOTED_TEXT = /"(\\.|[^"\\])*"/g;

export function withDeclaredTypes(schema: Schema, args: Schema): Schema {
    return convertFields(schema, args);
}

function convert(property: unknown, value: unknown): unknown {
    const schema = withoutNull(property);
    if (schema === undefined) return value;
    const read = typeof value === "string" ? fromText(value, typesOf(schema)) : value;
    if (Array.isArray(read)) return read.map((item) => convert(schema.items, item));
    return isObject(read) ? convertFields(schema, read) : read;
}

function convertFields(schema: Schema, fields: Schema): Schema {
    const properties = isObject(schema.properties) ? schema.properties : {};
    return Object.fromEntries(Object.entries(fields).map(([name, value]) =>
        [name, Object.hasOwn(properties, name) ? convert(properties[name], value) : value]));
}

/** An optional value's schema is the one choice beside null. Undefined when the schema cannot be judged. */
function withoutNull(property: unknown): Schema | undefined {
    if (!isObject(property) || UNSURE_KEYWORDS.some((key) => Object.hasOwn(property, key))) return undefined;
    const choices = property.anyOf ?? property.oneOf;
    if (choices === undefined) return property;
    if (!Array.isArray(choices) || (property.anyOf !== undefined && property.oneOf !== undefined)) return undefined;
    const others = choices.filter((choice) => !isObject(choice) || choice.type !== "null");
    return others.length === 1 ? withoutNull(others[0]) : undefined;
}

function typesOf(schema: Schema): readonly unknown[] {
    return Array.isArray(schema.type) ? schema.type : [schema.type];
}

function fromText(text: string, types: readonly unknown[]): unknown {
    if (types.includes("string")) return text;
    if (types.includes("boolean") && (text === "true" || text === "false")) return text === "true";
    if (LONG_NUMBER.test(text.replace(QUOTED_TEXT, ""))) return text;
    const isNumber = (types.includes("integer") && WHOLE_NUMBER.test(text))
        || (types.includes("number") && DECIMAL_NUMBER.test(text));
    if (isNumber) return Number(text);
    const parsed = parseJson(text);
    const fits = (types.includes("array") && Array.isArray(parsed)) || (types.includes("object") && isObject(parsed));
    return fits ? parsed : text;
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function isObject(value: unknown): value is Schema {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

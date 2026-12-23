/** One walk over a tool's arguments: converts sent text when asked, and reports only certain mismatches. */
import { isRecord, JSON_TYPES, jsonType, resolveRef, shortPath } from "../json-schema.ts";

export interface ArgumentReading {
    readonly values: unknown;
    readonly problem?: string;
}

/** Where a value sits: its path for messages, its nesting, and whether text converts here. */
interface Place {
    readonly path: string;
    readonly depth: number;
    readonly convert: boolean;
}

type Schema = Readonly<Record<string, unknown>>;

const MAX_STEPS = 50_000;
const MAX_DEPTH = 64;
const MAX_LISTED_VALUES = 10;
const MAX_LIST_CHARACTERS = 200;

const WHOLE_NUMBER = /^-?(0|[1-9]\d*)$/;
const DECIMAL_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;
// A number with more than 15 digits can change when it is read.
const LONG_NUMBER = /\d[\d.]{15,}/;
const QUOTED_TEXT = /"(\\.|[^"\\])*"/g;

class WorkLimit extends Error {}

/** Returns the arguments as they were sent, with no problem, when the walk runs past its limits. */
export function readArguments(
    schema: unknown,
    args: unknown,
    options: { readonly convertText: boolean },
): ArgumentReading {
    if (!isRecord(args)) return { values: args, problem: "arguments must be an object" };
    const place: Place = { path: "", depth: 0, convert: options.convertText };
    try {
        return new Reader(isRecord(schema) ? schema : {}).read(schema, args, place);
    } catch (error) {
        if (error instanceof WorkLimit) return { values: args };
        throw error;
    }
}

class Reader {
    private steps = 0;

    constructor(private readonly root: Schema) {}

    read(schema: unknown, value: unknown, place: Place): ArgumentReading {
        this.spend(place.depth);
        if (!isRecord(schema)) return { values: value };
        if (typeof schema.$ref === "string") {
            const target = resolveRef(this.root, schema.$ref);
            return target === undefined ? { values: value } : this.read(target, value, deeper(place));
        }
        const own = this.own(schema, value, place);
        return this.combine(schema, this.allOf(schema.allOf, own, place), place);
    }

    private own(schema: Schema, value: unknown, place: Place): ArgumentReading {
        const typed = place.convert && typeof value === "string" ? fromText(value, typeNames(schema)) : value;
        const children = Array.isArray(typed)
            ? this.items(schema, typed, place)
            : isRecord(typed) ? this.fields(schema, typed, place) : { values: typed };
        return {
            values: children.values,
            problem: firstOf(
                typeProblem(schema, typed, place.path),
                this.valueProblem(schema, typed, place.path),
                children.problem,
            ),
        };
    }

    private items(schema: Schema, list: readonly unknown[], place: Place): ArgumentReading {
        // Beside prefixItems, items describes only the later entries.
        if (!isRecord(schema.items) || schema.prefixItems !== undefined) return { values: list };
        const readings = list.map((item, index) =>
            this.read(schema.items, item, { ...deeper(place), path: `${place.path}[${index}]` }));
        return {
            values: keepIfSame(list, readings.map((reading) => reading.values)),
            problem: firstProblem(readings),
        };
    }

    private fields(schema: Schema, object: Schema, place: Place): ArgumentReading {
        const required = Array.isArray(schema.required)
            ? schema.required.filter((name): name is string => typeof name === "string")
            : [];
        const properties = isRecord(schema.properties) ? schema.properties : {};
        // A name that patternProperties may describe is not judged by additionalProperties.
        const otherFields = schema.patternProperties === undefined ? schema.additionalProperties : undefined;
        const missing = required.filter((name) => !Object.hasOwn(object, name)).map((name) => joinPath(place.path, name));
        const names = Object.keys(object);
        const readings = names.map((name) => {
            const child = object[name];
            // An optional null is not judged, at any depth.
            if (child === null && !required.includes(name)) return { values: child };
            const fieldSchema = Object.hasOwn(properties, name) ? properties[name] : otherFields;
            return this.read(fieldSchema, child, { ...deeper(place), path: joinPath(place.path, name) });
        });
        const values = readings.every((reading, index) => reading.values === object[names[index]!])
            ? object
            : Object.fromEntries(names.map((name, index) => [name, readings[index]!.values]));
        const missingProblem = missing.length > 0 ? `missing ${missing.map(shortPath).join(", ")}` : undefined;
        return { values, problem: missingProblem ?? firstProblem(readings) };
    }

    private allOf(branches: unknown, reading: ArgumentReading, place: Place): ArgumentReading {
        if (!Array.isArray(branches)) return reading;
        let current = reading;
        for (const branch of branches) {
            const next = this.read(branch, current.values, deeper(place));
            current = { values: next.values, problem: firstOf(current.problem, next.problem) };
        }
        return current;
    }

    /** anyOf and oneOf are both read as "at least one choice fits". */
    private combine(schema: Schema, reading: ArgumentReading, place: Place): ArgumentReading {
        let current = reading;
        for (const choices of [schema.anyOf, schema.oneOf]) {
            if (!Array.isArray(choices) || choices.length === 0) continue;
            const chosen = this.chooseFit(choices, current.values, place);
            current = { values: chosen.values, problem: firstOf(current.problem, chosen.problem) };
        }
        return current;
    }

    private chooseFit(choices: readonly unknown[], value: unknown, place: Place): ArgumentReading {
        const plain = { ...place, convert: false };
        if (choices.some((choice) => this.read(choice, value, plain).problem === undefined)) {
            return { values: value };
        }
        const converted = choices.map((choice) => this.read(choice, value, deeper(place)));
        const fitting = converted.filter((reading) => reading.problem === undefined);
        if (fitting.length === 1) return fitting[0]!;
        if (fitting.length > 1) return { values: value };
        const real = converted.filter((_reading, index) => !isNullOnly(choices[index]));
        return real.length === 1
            ? real[0]!
            : { values: value, problem: `no allowed form fits ${placeName(place.path)}` };
    }

    private valueProblem(schema: Schema, value: unknown, path: string): string | undefined {
        if (value === null && schema.nullable === true) return undefined;
        if (Object.hasOwn(schema, "const") && !this.equal(schema.const, value)) {
            return `${placeName(path)} must be ${JSON.stringify(schema.const)}`;
        }
        if (Array.isArray(schema.enum) && !schema.enum.some((entry) => this.equal(entry, value))) {
            return `${placeName(path)} must be one of ${listedValues(schema.enum)}`;
        }
        return undefined;
    }

    private equal(left: unknown, right: unknown): boolean {
        this.spend(0);
        if (left === right) return true;
        if (Array.isArray(left)) {
            return Array.isArray(right)
                && left.length === right.length
                && left.every((item, index) => this.equal(item, right[index]));
        }
        if (!isRecord(left) || !isRecord(right)) return false;
        const names = Object.keys(left);
        return names.length === Object.keys(right).length
            && names.every((name) => Object.hasOwn(right, name) && this.equal(left[name], right[name]));
    }

    private spend(depth: number): void {
        this.steps += 1;
        if (this.steps > MAX_STEPS || depth > MAX_DEPTH) throw new WorkLimit();
    }
}

function deeper(place: Place): Place {
    return { ...place, depth: place.depth + 1 };
}

function joinPath(path: string, name: string): string {
    return path === "" ? name : `${path}.${name}`;
}

function firstOf(...problems: readonly (string | undefined)[]): string | undefined {
    return problems.find((problem) => problem !== undefined);
}

function firstProblem(readings: readonly ArgumentReading[]): string | undefined {
    return readings.find((reading) => reading.problem !== undefined)?.problem;
}

function placeName(path: string): string {
    return path === "" ? "arguments" : shortPath(path);
}

/** The original list when no item changed, so unchanged input is returned as it came. */
function keepIfSame<T>(original: readonly T[], values: readonly T[]): readonly T[] {
    return values.every((value, index) => value === original[index]) ? original : values;
}

/** The declared types; none when the keyword is absent or malformed. */
function typeNames(schema: Schema): readonly unknown[] {
    if (schema.type === undefined) return [];
    return Array.isArray(schema.type) ? schema.type : [schema.type];
}

function typeProblem(schema: Schema, value: unknown, path: string): string | undefined {
    const types = typeNames(schema);
    // A type this reader does not know could accept the value, so nothing is refused.
    if (types.length === 0 || !types.every((type) => JSON_TYPES.includes(type))) return undefined;
    if (value === null && schema.nullable === true) return undefined;
    if (types.some((type) => jsonType(value) === type || (type === "integer" && Number.isInteger(value)))) {
        return undefined;
    }
    return `${placeName(path)} must be ${types.join(" or ")}`;
}

function isNullOnly(choice: unknown): boolean {
    if (!isRecord(choice)) return false;
    const types = typeNames(choice);
    return types.length > 0 && types.every((type) => type === "null");
}

function listedValues(values: readonly unknown[]): string {
    const shown = values.slice(0, MAX_LISTED_VALUES).map((value) => JSON.stringify(value)).join(", ");
    const text = values.length > MAX_LISTED_VALUES ? `${shown}, ...` : shown;
    return text.slice(0, MAX_LIST_CHARACTERS);
}

function fromText(text: string, types: readonly unknown[]): unknown {
    if (types.includes("string")) return text;
    if (types.includes("boolean") && (text === "true" || text === "false")) return text === "true";
    if (LONG_NUMBER.test(text.replace(QUOTED_TEXT, ""))) return text;
    const isNumber = (types.includes("integer") && WHOLE_NUMBER.test(text))
        || (types.includes("number") && DECIMAL_NUMBER.test(text));
    if (isNumber) return Number(text);
    const parsed = parseJson(text);
    const fits = (types.includes("array") && Array.isArray(parsed)) || (types.includes("object") && isRecord(parsed));
    return fits ? parsed : text;
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

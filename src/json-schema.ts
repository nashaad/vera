/** Helpers shared by the schema checks that read JSON Schema keywords. */

export const JSON_TYPES: readonly unknown[] = ["object", "array", "string", "number", "integer", "boolean", "null"];

const MAX_PATH_CHARACTERS = 200;

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jsonType(value: unknown): string {
    if (value === null) return "null";
    return Array.isArray(value) ? "array" : typeof value;
}

/** Property names come from the model, so a path is cut before it reaches a message. */
export function shortPath(path: string): string {
    return path.length <= MAX_PATH_CHARACTERS ? path : `${path.slice(0, MAX_PATH_CHARACTERS)}...`;
}

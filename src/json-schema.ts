/** Helpers shared by the schema checks that read JSON Schema keywords. */

export const DEFINITION_KEYWORDS: readonly string[] = ["$defs", "definitions"];
export const JSON_TYPES: readonly unknown[] = ["object", "array", "string", "number", "integer", "boolean", "null"];

const MAX_PATH_CHARACTERS = 200;

/** Resolves a local reference: "#" is the root, "#/$defs/name" a definition. Undefined when it names nothing. */
export function resolveRef(root: Readonly<Record<string, unknown>>, ref: string): unknown {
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

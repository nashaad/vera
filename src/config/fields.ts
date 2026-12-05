export type ConfigFieldSegment = string | number;

export function configValueAt(root: unknown, segments: readonly ConfigFieldSegment[]): unknown {
    let current = root;
    for (const segment of segments) {
        current = (current as Record<string, unknown>)[String(segment)];
    }
    return current;
}

export function removeConfigField(root: unknown, segments: readonly ConfigFieldSegment[]): void {
    const parent = configValueAt(root, segments.slice(0, -1));
    const last = segments[segments.length - 1]!;
    if (Array.isArray(parent) && typeof last === "number") {
        parent.splice(last, 1);
    } else if (isContainer(parent)) {
        delete (parent as Record<string, unknown>)[String(last)];
    }
}

export function locateConfigField(root: unknown, field: string): readonly ConfigFieldSegment[] | undefined {
    if (field.length === 0) return [];
    if (!isContainer(root)) return undefined;
    if (Array.isArray(root)) {
        const match = /^\[(\d+)\](.*)$/.exec(field);
        if (match === null) return undefined;
        const index = Number(match[1]);
        if (index >= root.length) return undefined;
        const rest = locateConfigField(root[index], match[2]!.replace(/^\./, ""));
        return rest === undefined ? undefined : [index, ...rest];
    }
    const object = root as Record<string, unknown>;
    for (const key of Object.keys(object).sort((a, b) => b.length - a.length)) {
        if (!field.startsWith(key)) continue;
        const rest = field.slice(key.length);
        if (rest.length > 0 && rest[0] !== "." && rest[0] !== "[") continue;
        const tail = locateConfigField(object[key], rest.replace(/^\./, ""));
        if (tail !== undefined) return [key, ...tail];
    }
    return undefined;
}

export function formatConfigField(segments: readonly ConfigFieldSegment[]): string {
    return segments.reduce<string>((text, segment) =>
        typeof segment === "number"
            ? `${text}[${segment}]`
            : text.length === 0 ? segment : `${text}.${segment}`, "");
}

function isContainer(value: unknown): value is object {
    return typeof value === "object" && value !== null;
}

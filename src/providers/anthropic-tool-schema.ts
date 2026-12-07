const TOP_LEVEL_COMBINATORS = new Set(["allOf", "anyOf", "oneOf"]);

// The Messages API rejects a combinator at the top of a tool input schema and
// accepts nested ones, so only the top level is rebuilt, and only when needed.
export function withoutTopLevelCombinators(
    schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
    const keys = Object.keys(schema);
    if (!keys.some((key) => TOP_LEVEL_COMBINATORS.has(key))) {
        return schema;
    }
    return Object.fromEntries(
        Object.entries(schema).filter(([key]) => !TOP_LEVEL_COMBINATORS.has(key)),
    );
}

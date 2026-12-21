// Session ids are file names behind the usage routes.
export function isUsageSessionId(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

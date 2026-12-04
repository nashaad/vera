import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type OpenTuiExport = "." | "./testing" | "./parser.worker";

export function resolveOpenTuiExport(releaseRoot: string, subpath: OpenTuiExport): string {
    const packageRoot = join(releaseRoot, "node_modules", "@opentui", "core");
    const manifest: unknown = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    const exports = typeof manifest === "object" && manifest !== null && "exports" in manifest
        ? manifest.exports
        : undefined;
    const entry = typeof exports === "string" && subpath === "."
        ? exports
        : typeof exports === "object" && exports !== null
            ? Reflect.get(exports, subpath)
            : undefined;
    const target = selectExportCondition(entry);
    if (typeof target !== "string" || !target.startsWith("./")) {
        throw new Error(`OpenTUI package has no usable Bun export for ${subpath}`);
    }
    const path = resolve(packageRoot, target);
    const packageRelative = relative(packageRoot, path);
    if (packageRelative.length === 0 || packageRelative === ".." || packageRelative.startsWith(`..${sep}`) || isAbsolute(packageRelative)) {
        throw new Error(`OpenTUI package export escapes its directory: ${subpath}`);
    }
    return path;
}

function selectExportCondition(value: unknown): unknown {
    if (typeof value !== "object" || value === null) return value;
    if (Array.isArray(value)) throw new Error("OpenTUI package export arrays are not supported");
    for (const [condition, entry] of Object.entries(value)) {
        if (condition !== "bun" && condition !== "node" && condition !== "import" && condition !== "default") continue;
        const target = selectExportCondition(entry);
        if (target !== undefined) return target;
    }
    return undefined;
}

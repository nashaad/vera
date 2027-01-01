import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { runtimePath } from "../release/runtime-path.ts";

/** Everything the host and guest binaries are built from. */
export const HELPER_SOURCES = ["go/go.mod", "go/cmd/vera-airlock", "go/cmd/vera-airlock-guest", "go/internal/airlock"];

// A release ships no Go sources, so packing records their version in this file.
const STAMP = "airlock-helper-version";

function sourceFiles(root: string, path: string): string[] {
    if (!statSync(join(root, path)).isDirectory()) return [path];
    return readdirSync(join(root, path))
        .filter((name) => !name.endsWith("_test.go"))
        .flatMap((name) => sourceFiles(root, `${path}/${name}`));
}

function hashSources(root: string): string {
    const hash = createHash("sha256");
    for (const file of HELPER_SOURCES.flatMap((path) => sourceFiles(root, path)).sort()) {
        // A checkout with CRLF line endings holds the same sources.
        hash.update(`${file}\0${readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n")}\0`);
    }
    return hash.digest("hex").slice(0, 16);
}

/** The helper version of a source or release root, or undefined when it cannot be told. */
export function helperVersionAt(root: string): string | undefined {
    try {
        if (existsSync(join(root, "go", "internal", "airlock"))) return hashSources(root);
        return readFileSync(join(root, STAMP), "utf8").trim() || undefined;
    } catch {
        return undefined;
    }
}

/** A release packed without the sources gets no stamp, so its Airlock runs nothing. */
export function writeHelperStamp(releaseRoot: string, sourceRoot: string): void {
    const version = helperVersionAt(sourceRoot);
    if (version !== undefined) writeFileSync(join(releaseRoot, STAMP), `${version}\n`);
}

let expected: { readonly version: string | undefined } | undefined;

/** The helper version this Vera needs. Read once: it belongs to the code that is running. */
export function expectedHelperVersion(): string | undefined {
    expected ??= { version: helperVersionAt(runtimePath(fileURLToPath(new URL("../../", import.meta.url)), ".")) };
    return expected.version;
}

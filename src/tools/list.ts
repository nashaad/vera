import { isAbsolute, sep } from "node:path";

import type { RegisteredTool, ToolOutput } from "./types.ts";
import { resolveReadPath } from "./files.ts";
import { waitForReadPath } from "./read-path-wait.ts";

const DEFAULT_MAX_RESULTS = 250;
const MAX_RESULTS_CAP = 1000;

const DESCRIPTION = [
    "List files and directories under a path using filesystem APIs, not by",
    "parsing `ls`. Read-only. Always use this tool instead of running `ls`,",
    "`find`, or `tree` through the bash tool: those go through a shell, cost a",
    "permission decision, and have no result cap. Use `glob` to filter and",
    "`offset` to page through a large directory.",
].join(" ");

export const listTool: RegisteredTool = {
    permissionInputs: [{ field: "path", kind: "path", verb: "read" }],
    definition: {
        name: "list",
        description: DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string" },
                glob: { type: "string" },
                recursive: { type: "boolean" },
                hidden: { type: "boolean" },
                offset: { type: "integer", minimum: 0 },
                max_results: { type: "integer", minimum: 1 },
            },
            required: ["path"],
            additionalProperties: false,
        },
    },
    async execute(input, context, signal): Promise<ToolOutput> {
        signal.throwIfAborted();
        const requestedPath = workspacePath(input, "path");
        const resolved = await waitForReadPath(
            resolveReadPath(context.workspace, requestedPath), signal,
        );
        if (resolved.kind !== "resolved") {
            return { kind: "output", output: "Listing stopped.", isError: true };
        }
        const targetPath = resolved.path;
        const recursive = input.recursive === true;
        const hidden = input.hidden === true;
        const globValue = input.glob;
        if (globValue !== undefined && typeof globValue !== "string") {
            throw new Error("list tool glob must be a string");
        }
        if (globValue !== undefined) {
            assertGlobStaysInside(globValue);
        }
        const maxResults = parseMaxResults(input.max_results);
        const offset = parseOffset(input.offset);
        const pattern = `${recursive ? "**/" : ""}${globValue ?? "*"}`;

        signal.throwIfAborted();
        const glob = new Bun.Glob(pattern);
        const paths = await collectEntries(glob.scan({
            cwd: targetPath,
            dot: hidden,
            onlyFiles: false,
            absolute: true,
        }), targetPath, signal);
        if (paths === undefined) {
            return { kind: "output", output: "Listing stopped.", isError: true };
        }
        paths.sort();
        return {
            kind: "output",
            output: formatEntries(paths, maxResults, offset),
            isError: false,
        };
    },
};

async function collectEntries(
    entries: AsyncIterable<string>,
    directory: string,
    signal: AbortSignal,
): Promise<string[] | undefined> {
    const iterator = entries[Symbol.asyncIterator]();
    let paths: string[] = [];
    let onAbort!: () => void;
    const stopped = new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined);
    });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    const scan = (async (): Promise<string[]> => {
        while (!signal.aborted) {
            const entry = await iterator.next();
            if (entry.done || signal.aborted) break;
            if (isUnderDirectory(entry.value, directory)) paths.push(entry.value);
        }
        return paths;
    })();
    try {
        const result = await Promise.race([scan, stopped]);
        if (result === undefined) {
            paths = [];
            try {
                void iterator.return?.().catch(() => undefined);
            } catch {}
        }
        return result;
    } finally {
        signal.removeEventListener("abort", onAbort);
    }
}

// The trailing separator keeps a sibling such as `space-other` from matching.
export function isUnderDirectory(entry: string, directory: string): boolean {
    const prefix = directory.endsWith(sep) ? directory : `${directory}${sep}`;
    return entry.startsWith(prefix);
}

function assertGlobStaysInside(glob: string): void {
    if (isAbsolute(glob)) {
        throw new Error(
            "list tool glob cannot be an absolute path: it is matched "
                + "inside the listed path. Pass the directory as path instead.",
        );
    }
    if (glob.split(/[/\\{},]/).includes("..")) {
        throw new Error(
            'list tool glob cannot contain a ".." segment: results must '
                + "stay under the listed path. List the parent directory "
                + "as path instead.",
        );
    }
}

function formatEntries(
    paths: readonly string[],
    maxResults: number,
    offset: number,
): string {
    if (paths.length === 0) {
        return "(no entries)";
    }
    if (offset >= paths.length) {
        return `(no entries at offset ${offset}; ${paths.length} total)`;
    }
    const shown = paths.slice(offset, offset + maxResults);
    const end = offset + shown.length;
    if (offset === 0 && end >= paths.length) {
        return shown.join("\n");
    }
    return `${shown.join("\n")}\n(showing ${offset + 1}-${end} of `
        + `${paths.length}; pass offset=${end} for more)`;
}

function parseMaxResults(value: unknown): number {
    if (value === undefined) {
        return DEFAULT_MAX_RESULTS;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
        throw new Error("list tool max_results must be a positive integer");
    }
    return Math.min(value, MAX_RESULTS_CAP);
}

function parseOffset(value: unknown): number {
    if (value === undefined) {
        return 0;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        throw new Error("list tool offset must be a non-negative integer");
    }
    return value;
}

function workspacePath(
    input: Readonly<Record<string, unknown>>,
    field: string,
): string {
    const value = input[field];
    if (typeof value !== "string") {
        throw new Error(`list tool requires a string ${field}`);
    }
    return value || ".";
}

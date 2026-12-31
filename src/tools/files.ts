import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import type { RegisteredTool } from "./types.ts";
import type { HookToolCall } from "../sdk/hooks.ts";
import { skillFileRefusal } from "../skills/file-check.ts";
import { SKILL_FILENAME } from "../skills/package.ts";
import { secretFileRefusal } from "../secret-files.ts";
import { misleadsWindows } from "./windows-paths.ts";

export const READ_MAX_LINES = 1000;

const BINARY_PROBE_BYTES = 8 * 1024;

export const readTool: RegisteredTool = {
    group: "files_shell",
    placement: "vm",
    permissionInputs: [{ field: "path", kind: "path", verb: "read" }],
    definition: {
        name: "read",
        description: "Read a UTF-8 text file at any path available to Vera. "
            + "Relative paths resolve from the workspace. Output is "
            + "line-numbered as `N<TAB>line`, starting from the requested "
            + "offset. `offset` and `limit` are 1-indexed line numbers; a read "
            + `returns at most ${READ_MAX_LINES} lines and names the offset `
            + "to continue with when more remain.",
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string" },
                offset: {
                    type: "integer",
                    minimum: 1,
                    description: "Line number to start reading from (1-indexed).",
                },
                limit: {
                    type: "integer",
                    minimum: 1,
                    description: "How many lines to read (capped at 1000).",
                },
            },
            required: ["path"],
            additionalProperties: false,
        },
    },
    async execute(input, context) {
        const path = requiredString(input, "path", "read");
        const offset = optionalInteger(input, "offset", 1) ?? 1;
        const requestedLimit = optionalInteger(input, "limit", 1);
        const limit = Math.min(requestedLimit ?? READ_MAX_LINES, READ_MAX_LINES);
        const safePath = await resolveReadPath(context.workspace, path);
        const secretRefusal = secretFileRefusal(safePath, path);
        if (secretRefusal !== undefined) {
            return { kind: "output", output: secretRefusal, isError: true };
        }
        const deviceRefusal = await deviceFileRefusal(safePath, path);
        if (deviceRefusal !== undefined) {
            return { kind: "output", output: deviceRefusal, isError: true };
        }
        if (basename(safePath) === SKILL_FILENAME) {
            const check = {
                repoRoot: context.workspace,
                path: safePath,
                allowedSkills: context.allowedSkills,
                isSubagent: context.isSubagent,
                userInvokedSkill: context.userInvokedSkill,
            };
            const refusal = await (context.checkSkillFile ?? skillFileRefusal)(check);
            if (refusal !== undefined) {
                return { kind: "output", output: refusal, isError: true };
            }
        }
        const file = Bun.file(safePath);
        const size = file.size;

        const binary = await binaryRefusal(file, path, size);
        if (binary !== undefined) {
            return { kind: "output", output: binary, isError: true };
        }

        const text = size === 0 ? "" : await file.text();
        const page = formatReadPage(text, path, offset, limit);
        if (page.reachesEnd) context.recordFileSnapshot(safePath, text);
        return { kind: "output", output: page.output, isError: page.isError };
    },
};

export interface ReadPage {
    readonly output: string;
    readonly isError: boolean;
    /** The page reaches the last line, so the read counts for a later edit. */
    readonly reachesEnd: boolean;
}

/** Formats one page of a text file the way the read tool shows it. */
export function formatReadPage(
    text: string,
    path: string,
    offset: number,
    limit: number,
): ReadPage {
    const lines = text.split("\n");
    const totalLines = text === ""
        ? 0
        : lines.length - (text.endsWith("\n") ? 1 : 0);

    if (totalLines === 0) {
        return { output: "", isError: false, reachesEnd: true };
    }
    if (offset > totalLines) {
        return {
            output: `Offset ${offset} is past the end of ${path} `
                + `(${totalLines} line${totalLines === 1 ? "" : "s"}).`,
            isError: true,
            reachesEnd: false,
        };
    }

    const start = offset - 1;
    const end = Math.min(start + limit, totalLines);
    const page = lines.slice(start, end);
    const reachesEnd = end === totalLines;

    const numbered = page
        .map((line, index) => `${start + index + 1}\t${line}`)
        .join("\n");
    const footer = reachesEnd
        ? `[vera] Showing lines ${start + 1}-${end} of ${totalLines}.`
        : `[vera] Showing lines ${start + 1}-${end} of ${totalLines}. `
            + `Use offset=${end + 1} to continue. Editing this file needs `
            + "a read through its last line first.";
    return { output: `${numbered}\n${footer}`, isError: false, reachesEnd };
}

/**
 * The refusal for a named pipe or a device. Reading one can wait for ever or
 * never end, and a link in a repo can point at one.
 */
export async function deviceFileRefusal(
    realPath: string,
    path: string,
): Promise<string | undefined> {
    const found = await stat(realPath).catch(() => undefined);
    if (found === undefined || found.isFile() || found.isDirectory()) {
        return undefined;
    }
    return `${path} is a pipe or a device, so it was not opened. This tool takes regular files.`;
}

async function binaryRefusal(
    file: ReturnType<typeof Bun.file>,
    path: string,
    size: number,
): Promise<string | undefined> {
    if (size === 0) {
        return undefined;
    }
    const probe = new Uint8Array(
        await file.slice(0, Math.min(size, BINARY_PROBE_BYTES)).arrayBuffer(),
    );
    return utf8Refusal(probe, path, size);
}

/** The refusal for bytes that are not UTF-8 text, judged on a leading probe. */
export function utf8Refusal(
    bytes: Uint8Array,
    path: string,
    size: number,
): string | undefined {
    if (size === 0) return undefined;
    const probe = bytes.subarray(0, Math.min(bytes.length, BINARY_PROBE_BYTES));
    const decodable = probe.includes(0)
        ? false
        : isDecodableUtf8(probe, probe.length < size);
    if (decodable) {
        return undefined;
    }
    return `${path} is not UTF-8 text (${size} bytes). Inspect it through `
        + "bash (for example `file` or `xxd`).";
}

function isDecodableUtf8(probe: Uint8Array, partial: boolean): boolean {
    try {
        new TextDecoder("utf-8", { fatal: true }).decode(probe);
        return true;
    } catch {
        if (!partial) {
            return false;
        }
        try {
            new TextDecoder("utf-8", { fatal: true })
                .decode(probe.subarray(0, Math.max(0, probe.length - 4)));
            return true;
        } catch {
            return false;
        }
    }
}

export function optionalInteger(
    input: Readonly<Record<string, unknown>>,
    field: string,
    minimum: number,
): number | undefined {
    const value = input[field];
    if (value === undefined) {
        return undefined;
    }
    if (
        typeof value !== "number"
        || !Number.isInteger(value)
        || value < minimum
    ) {
        throw new Error(
            `read tool ${field} must be an integer of at least ${minimum}`,
        );
    }
    return value;
}

export const writeTool: RegisteredTool = {
    group: "files_shell",
    placement: "vm",
    permissionInputs: [{ field: "path", kind: "path", verb: "write" }],
    definition: {
        name: "write",
        description: "Create a new UTF-8 text file, or completely replace an existing one. Replacement is total: any existing content not included in this call is destroyed. To modify an existing file (append, insert, or change part of it), use edit instead. Relative paths resolve from the workspace.",
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string" },
                content: { type: "string" },
            },
            required: ["path", "content"],
            additionalProperties: false,
        },
    },
    async execute(input, context) {
        const path = requiredString(input, "path", "write");
        const content = requiredString(input, "content", "write");
        return context.enqueueFileMutation(async () => {
            const target = await resolveWriteTarget(context.workspace, path);
            const safePath = target.path;
            const secretRefusal = secretFileRefusal(safePath, path);
            if (secretRefusal !== undefined) {
                return { kind: "output", output: secretRefusal, isError: true };
            }
            const deviceRefusal = await deviceFileRefusal(safePath, path);
            if (deviceRefusal !== undefined) {
                return { kind: "output", output: deviceRefusal, isError: true };
            }
            const previousFile = Bun.file(safePath);
            const existedBefore = await previousFile.exists();
            let previousContent = "";
            if (existedBefore) {
                if (!context.hasFileSnapshot(safePath)) {
                    context.assertFreshFileSnapshot(
                        safePath,
                        "",
                        path,
                        "replacing",
                    );
                }
                previousContent = await previousFile.text();
                context.assertFreshFileSnapshot(
                    safePath,
                    previousContent,
                    path,
                    "replacing",
                );
                await context.stashPreimage(safePath, previousContent);
            }
            if (target.missingFolders.length > 0) {
                await mkdir(dirname(safePath), { recursive: true });
            }
            const bytesWritten = await Bun.write(safePath, content);
            context.recordFileSnapshot(safePath, content);
            const { fileChangePresentation } = await import("./diff-presentation.ts");
            return {
                kind: "output",
                output: writeResultSummary(
                    path,
                    content,
                    bytesWritten,
                    existedBefore,
                    previousContent,
                    target.missingFolders,
                ),
                isError: false,
                presentation: fileChangePresentation(
                    path,
                    safePath,
                    previousContent,
                    content,
                    context,
                ),
            };
        });
    },
};

export function writeResultSummary(
    path: string,
    content: string,
    bytesWritten: number,
    existedBefore: boolean,
    previousContent: string,
    createdFolders: readonly string[],
): string {
    const written = `Wrote ${lineCount(content)} (${bytesWritten.toLocaleString()} bytes) to ${path}`;
    const summary = existedBefore
        ? `${written}, fully replacing the previous content: ${lineCount(previousContent)} (${Buffer.byteLength(previousContent).toLocaleString()} bytes)`
        : `${written} (new file)`;
    if (createdFolders.length === 0) {
        return summary;
    }
    const noun = createdFolders.length === 1 ? "folder" : "folders";
    return `Created ${noun} ${createdFolders.join(", ")}.\n${summary}`;
}

function lineCount(content: string): string {
    const count = content === ""
        ? 0
        : content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
    return `${count.toLocaleString()} line${count === 1 ? "" : "s"}`;
}

export async function resolveReadPath(
    workspace: string,
    requestedPath: string,
): Promise<string> {
    const root = await realpath(workspace);
    const candidate = resolve(root, requestedPath);
    try {
        return await realpath(candidate);
    } catch (error) {
        if (!isMissingPathError(error)) throw error;
        const listHint = looksLikeSeveralPaths(requestedPath)
            ? " `path` takes one file or folder; call the tool once for each path."
            : "";
        throw new Error(`Path not found: ${requestedPath}.${listHint}`);
    }
}

function looksLikeSeveralPaths(requestedPath: string): boolean {
    const explicitlySeparated = requestedPath.split(/[,;\r\n]/).map((part) =>
        part.trim()
    );
    if (
        explicitlySeparated.length > 1
        && explicitlySeparated.every(looksLikePathPart)
    ) {
        return true;
    }

    const spaceSeparated = requestedPath.trim().split(/\s+/);
    return spaceSeparated.length > 1
        && spaceSeparated.every(looksLikePathPart);
}

function looksLikePathPart(path: string): boolean {
    return /[\\/]/.test(path) || /^[^/\\\s]+\.[^/\\\s]+$/.test(path);
}

export interface WriteTarget {
    readonly path: string;
    readonly missingFolders: readonly string[];
}

export async function resolveWritePath(
    workspace: string,
    requestedPath: string,
): Promise<string> {
    return (await resolveWriteTarget(workspace, requestedPath)).path;
}

// Resolution creates nothing. The nearest existing ancestor is resolved so
// links in the existing part are followed and checked, and the missing
// segments are rejoined onto its real path.
export async function resolveWriteTarget(
    workspace: string,
    requestedPath: string,
): Promise<WriteTarget> {
    const root = await realpath(workspace);
    const candidate = resolve(root, requestedPath);

    try {
        return { path: await realpath(candidate), missingFolders: [] };
    } catch (error) {
        if (!isMissingPathError(error) && !isNotDirectoryError(error)) {
            throw error;
        }
        if (isMissingPathError(error) && await pathEntryExists(candidate)) {
            throw new Error(`Path is an unresolved symbolic link: ${requestedPath}`);
        }
    }

    const missing: string[] = [basename(candidate)];
    let current = dirname(candidate);
    for (;;) {
        let ancestor: string;
        try {
            ancestor = await realpath(current);
        } catch (error) {
            if (!isMissingPathError(error) && !isNotDirectoryError(error)) {
                throw error;
            }
            if (isMissingPathError(error) && await pathEntryExists(current)) {
                throw new Error(`Path is an unresolved symbolic link: ${requestedPath}`);
            }
            missing.push(basename(current));
            const parent = dirname(current);
            if (parent === current) {
                throw error;
            }
            current = parent;
            continue;
        }
        if (!(await stat(ancestor)).isDirectory()) {
            throw new Error(
                `Cannot write ${requestedPath}: ${basename(ancestor)} is a file, not a folder`,
            );
        }
        const segments = [...missing].reverse();
        const folders = segments.slice(0, -1);
        return {
            path: join(ancestor, ...segments),
            missingFolders: folders.map((_, index) =>
                join(...folders.slice(0, index + 1))),
        };
    }
}

export async function resolveFileToolPermissionCall(
    workspace: string,
    toolCall: HookToolCall,
): Promise<HookToolCall> {
    if (
        toolCall.name !== "read"
        && toolCall.name !== "write"
        && toolCall.name !== "edit"
        && toolCall.name !== "grep"
        && toolCall.name !== "list"
    ) {
        return toolCall;
    }
    const requestedPath = toolCall.input.path;
    if (typeof requestedPath !== "string") {
        return toolCall;
    }
    // Only looking at a network share already signs in to its server.
    if (misleadsWindows(requestedPath, workspace)) {
        return toolCall;
    }
    const path = toolCall.name === "write"
        ? await resolveWritePath(workspace, requestedPath)
        : await resolveReadPath(workspace, requestedPath);
    return {
        ...toolCall,
        input: { ...toolCall.input, path },
    };
}

export async function resolveFileToolPermissionContext(
    workspace: string,
    toolCall: HookToolCall,
): Promise<{ readonly workspace: string; readonly toolCall: HookToolCall }> {
    return {
        workspace: await realpath(workspace),
        toolCall: await resolveFileToolPermissionCall(workspace, toolCall),
    };
}

async function pathEntryExists(path: string): Promise<boolean> {
    try {
        await lstat(path);
        return true;
    } catch (error) {
        if (isMissingPathError(error)) {
            return false;
        }
        throw error;
    }
}

function isMissingPathError(value: unknown): boolean {
    return isErrorCode(value, "ENOENT");
}

function isNotDirectoryError(value: unknown): boolean {
    return isErrorCode(value, "ENOTDIR");
}

function isErrorCode(value: unknown, code: string): boolean {
    return value instanceof Error
        && "code" in value
        && value.code === code;
}

export function requiredString(
    input: Readonly<Record<string, unknown>>,
    field: string,
    tool: string,
): string {
    const value = input[field];
    if (typeof value !== "string") {
        throw new Error(`${tool} tool requires a string ${field}`);
    }
    return value;
}

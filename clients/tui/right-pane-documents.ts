import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TUI_MARKDOWN_SCAN_LIMIT = 256 * 1024;
export const TUI_MARKDOWN_REFERENCE_LIMIT = 100;
export const TUI_MARKDOWN_FILE_LIMIT = 1024 * 1024;

function localFilePath(value: string): string | undefined {
    let path = value;
    if (/^file:/i.test(path)) {
        try {
            const url = new URL(path);
            if (url.hostname && url.hostname !== "localhost") return undefined;
            path = fileURLToPath(url);
        } catch {
            return undefined;
        }
    } else if (/^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith("//")) {
        return undefined;
    }
    if (!path || /[\x00-\x1f\x7f]/.test(path)) return undefined;
    return path;
}

function localMarkdownPath(value: string): string | undefined {
    const path = localFilePath(value);
    return path && /\.md$/i.test(path) ? path : undefined;
}

export function collectTuiMarkdownReferences(text: string, workspace: string): string[] {
    return collectReferences(text, workspace, true);
}

export function collectTuiLocalFileReferences(text: string, workspace: string): string[] {
    return collectReferences(text, workspace, false);
}

function collectReferences(text: string, workspace: string, markdownOnly: boolean): string[] {
    const input = text.slice(0, TUI_MARKDOWN_SCAN_LIMIT);
    const references: string[] = [];
    const seen = new Set<string>();
    // Match links and standalone paths as whole tokens, so URL suffixes are not paths.
    const tokens = /!?\[[^\]\n]*\]\((?:<([^>\n]+)>|([^\s)]+))(?:\s+['"][^\n]*?['"])?\)|`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|[^\s`<>()[\]{}]+/g;
    for (const match of input.matchAll(tokens)) {
        let candidate = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[0];
        if (markdownOnly && match[0].startsWith("![")) continue;
        if (!match[1] && !match[2] && !match[3] && !match[4] && !match[5]) candidate = candidate.replace(/^["']+|["',;!?]+$/g, "");
        if (match[1] || match[2]) {
            try { candidate = decodeURI(candidate); } catch { continue; }
        }
        const path = markdownOnly ? localMarkdownPath(candidate) : localFilePath(candidate);
        if (!markdownOnly && path !== undefined && !/[\\/]/.test(path)
            && !/\.[a-z\d]{1,12}$/i.test(path)) continue;
        const expanded = path?.startsWith("~/") ? homedir() + path.slice(1) : path;
        const absolute = expanded === undefined ? undefined : resolve(workspace, expanded);
        if (absolute && !seen.has(absolute)) {
            seen.add(absolute);
            references.push(absolute);
            if (references.length === TUI_MARKDOWN_REFERENCE_LIMIT) break;
        }
    }
    return references;
}

export function resolveTuiMarkdownPath(path: string, baseDirectory: string): string {
    const trimmed = path.trim();
    const local = localMarkdownPath(trimmed);
    if (!local || !baseDirectory) throw new Error("Choose a local .md file and a base directory.");
    const expanded = local.startsWith("~/") ? homedir() + local.slice(1) : local;
    return resolve(baseDirectory, expanded);
}

export function resolveTuiLocalFilePath(path: string, baseDirectory: string): string {
    const local = localFilePath(path.trim());
    if (!local || !baseDirectory) throw new Error("Choose a local file and a base directory.");
    const expanded = local.startsWith("~/") ? homedir() + local.slice(1) : local;
    return resolve(baseDirectory, expanded);
}

export async function isTuiLocalFile(path: string, baseDirectory: string): Promise<boolean> {
    try {
        return (await stat(resolveTuiLocalFilePath(path, baseDirectory))).isFile();
    } catch {
        return false;
    }
}

export async function readTuiMarkdownFile(path: string, baseDirectory: string): Promise<string> {
    const absolute = resolveTuiMarkdownPath(path, baseDirectory);
    return readTuiTextFile(absolute, "Markdown");
}

export async function readTuiSourceFile(path: string, baseDirectory: string): Promise<string> {
    const absolute = resolveTuiLocalFilePath(path, baseDirectory);
    return readTuiTextFile(absolute, "Source");
}

async function readTuiTextFile(absolute: string, kind: "Markdown" | "Source"): Promise<string> {
    let file;
    try {
        file = await open(absolute, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    } catch (error) {
        throw new Error(`Cannot open ${kind} file ${absolute}. Check that it exists and is readable.`, { cause: error });
    }
    try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new Error(`Cannot open ${absolute}: choose a regular ${kind} file.`);
        if (stat.size > TUI_MARKDOWN_FILE_LIMIT) throw new Error(`${kind} file ${absolute} exceeds the ${TUI_MARKDOWN_FILE_LIMIT}-byte limit. Choose a smaller file.`);
        const buffer = Buffer.allocUnsafe(Math.min(TUI_MARKDOWN_FILE_LIMIT + 1, Math.max(1, stat.size + 1)));
        let size = 0;
        while (size < buffer.length) {
            const result = await file.read(buffer, size, buffer.length - size, null);
            if (result.bytesRead === 0) break;
            size += result.bytesRead;
        }
        if (size === buffer.length) {
            const extra = Buffer.allocUnsafe(1);
            const result = await file.read(extra, 0, 1, null);
            if (size > TUI_MARKDOWN_FILE_LIMIT || result.bytesRead !== 0) {
                throw new Error(`${kind} file ${absolute} changed or exceeds the ${TUI_MARKDOWN_FILE_LIMIT}-byte limit. Try again or choose a smaller file.`);
            }
        }
        const bytes = buffer.subarray(0, size);
        if (kind === "Source") {
            try {
                if (bytes.includes(0)) throw new Error("NUL byte");
                return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            } catch (error) {
                throw new Error(`Cannot open ${absolute}: choose a UTF-8 text file.`, { cause: error });
            }
        }
        return bytes.toString("utf8");
    } finally {
        await file.close();
    }
}

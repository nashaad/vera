import type { RegisteredTool, ToolOutput } from "./types.ts";
import { resolveReadPath } from "./files.ts";
import { secretFileRefusal } from "../secret-files.ts";
import { redactCutEnd, secretSearchGlobs } from "./home-secrets.ts";
import { waitForReadPath } from "./read-path-wait.ts";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";
import { findRipgrep } from "./ripgrep-binary.ts";
import { SECRET_SEARCH_GLOBS } from "./secret-file-names.ts";
import { ripgrepExclusion, searchFoldersFromOptions, waitForSearchSkips, withSkippedFoldersNotice } from "./search-folders.ts";

const DEFAULT_MAX_RESULTS = 250;
const MAX_LINE_BYTES = 2 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024;
const MAX_SCANNED_LINES = 20_000;
const MAX_RESULTS_CAP = 1000;
const MAX_CONTEXT_LINES = 50;
const SEARCH_TIMEOUT_MS = 60_000;
const MAX_ERROR_LINES = 5;
const MAX_ERROR_DETAIL_LINES = 40;
const MAX_ERROR_BYTES = 8 * 1024;
const OUTPUT_MODES = ["files_with_matches", "content", "count"] as const;
type OutputMode = (typeof OUTPUT_MODES)[number];

export function ripgrepNotFoundMessage(platform: NodeJS.Platform = process.platform): string {
    if (platform === "win32") {
        return "ripgrep (rg) is required for the grep tool but was not found on PATH. "
            + "Install it (e.g. `winget install BurntSushi.ripgrep.MSVC`) and try again.";
    }
    return "ripgrep (rg) is required for the grep "
        + "tool but was not found on PATH. Install it (e.g. `brew install "
        + "ripgrep`, `apt install ripgrep`) and try again.";
}

const DESCRIPTION = [
    "Search file contents with ripgrep. Read-only; does not go through a shell.",
    "Always use this tool to search file contents. NEVER invoke `grep`, `rg`,",
    "`ack`, or `find -exec grep` through the bash tool: those go through a",
    "shell, cost a permission decision, and have no result cap.",
    "Supports full regex syntax, `glob` and `type` filters, context lines,",
    "and `offset` for paging through a large result set.",
].join(" ");

export const grepTool: RegisteredTool = {
    group: "files_shell",
    placement: "vm",
    permissionInputs: [{ field: "path", kind: "path", verb: "read" }],
    definition: {
        name: "grep",
        description: DESCRIPTION,
        inputSchema: {
            type: "object",
            properties: {
                pattern: { type: "string" },
                path: { type: "string" },
                case_insensitive: { type: "boolean" },
                fixed_strings: { type: "boolean" },
                word_regexp: { type: "boolean" },
                multiline: { type: "boolean" },
                glob: { type: "string" },
                type: { type: "string" },
                hidden: { type: "boolean" },
                before_context: { type: "integer", minimum: 0 },
                after_context: { type: "integer", minimum: 0 },
                context: { type: "integer", minimum: 0 },
                offset: { type: "integer", minimum: 0 },
                max_results: { type: "integer", minimum: 1 },
                output_mode: { type: "string", enum: [...OUTPUT_MODES] },
            },
            required: ["pattern", "path"],
            additionalProperties: false,
        },
    },
    async execute(input, context, signal): Promise<ToolOutput> {
        signal.throwIfAborted();
        const startedAt = performance.now();
        const pattern = grepRequiredString(input, "pattern");
        const requestedPath = workspacePath(input, "path");
        const resolved = await waitForReadPath(
            resolveReadPath(context.workspace, requestedPath), signal, SEARCH_TIMEOUT_MS,
        );
        if (resolved.kind === "aborted") {
            return { kind: "output", output: "(no output)\nSearch stopped; results are partial.", isError: true };
        }
        if (resolved.kind === "timeout") return searchTimeout();
        const targetPath = resolved.path;
        const refusal = secretFileRefusal(targetPath, requestedPath);
        if (refusal !== undefined) return { kind: "output", output: refusal, isError: true };
        const remainingForSkips = SEARCH_TIMEOUT_MS - (performance.now() - startedAt);
        if (remainingForSkips <= 0) return searchTimeout();
        const toolOptions = context.toolOptions;
        const planned = await waitForSearchSkips(targetPath, searchFoldersFromOptions(toolOptions), signal, remainingForSkips);
        if (planned.kind === "aborted") {
            return { kind: "output", output: "(no output)\nSearch stopped; results are partial.", isError: true };
        }
        if (planned.kind === "timeout") return searchTimeout();
        const skips = planned.skips;
        const { args, maxResults, offset, anchored } = ripgrepArgs(input, pattern, targetPath, skips.paths);

        signal.throwIfAborted();
        const remaining = SEARCH_TIMEOUT_MS - (performance.now() - startedAt);
        const result = remaining <= 0
            ? searchTimeout()
            : await runRipgrep(args, maxResults, offset, signal, remaining, skips.paths.length > 0 || anchored ? targetPath : undefined);
        return { ...result, output: withSkippedFoldersNotice(result.output, skips, toolOptions.searchSkipFoldersInvalid === true) };
    },
};

/** The rg argv (starting with "rg") and paging for one grep call. */
export function ripgrepArgs(
    input: Readonly<Record<string, unknown>>,
    pattern: string,
    targetPath: string,
    skipPaths: readonly string[] = [],
    // The path on this computer, when rg searches it under another name.
    hostTargetPath = targetPath,
): {
    readonly args: string[];
    readonly maxResults: number;
    readonly offset: number;
    /** Some exclusions are relative to the target, so rg must run in it. */
    readonly anchored: boolean;
} {
    const outputMode = parseOutputMode(input.output_mode);
    const maxResults = parseMaxResults(input.max_results);
    const offset = parseCount(
        input.offset,
        "offset",
        0,
        Number.MAX_SAFE_INTEGER,
    );

    const args = ["rg", "--color=never", "--no-heading"];
    if (input.hidden === true) {
        args.push("--hidden");
    }
    if (input.case_insensitive === true) {
        args.push("--ignore-case");
    }
    if (input.fixed_strings === true) {
        args.push("--fixed-strings");
    }
    if (input.word_regexp === true) {
        args.push("--word-regexp");
    }
    if (input.multiline === true) {
        args.push("--multiline", "--multiline-dotall");
    }
    if (typeof input.glob === "string" && input.glob.trim().length > 0) {
        args.push("--glob", input.glob);
    }
    if (typeof input.type === "string" && input.type.trim().length > 0) {
        args.push("--type", input.type);
    }
    if (outputMode === "files_with_matches") {
        args.push("--files-with-matches");
    } else if (outputMode === "count") {
        args.push("--count");
    } else {
        args.push("--line-number");
        pushContextArgs(args, input);
    }
    const excludeFlag = process.platform === "darwin" || process.platform === "win32" ? "--iglob" : "--glob";
    for (const path of skipPaths) {
        args.push(excludeFlag, ripgrepExclusion(targetPath, path));
    }
    // After the caller's glob: the later glob wins.
    const secretGlobs = secretSearchGlobs(hostTargetPath);
    for (const glob of SECRET_SEARCH_GLOBS) args.push(excludeFlag, `!${glob}`);
    for (const glob of secretGlobs.globs) args.push(excludeFlag, glob);
    args.push("--", pattern, targetPath);
    return { args, maxResults, offset, anchored: secretGlobs.anchored };
}

function pushContextArgs(
    args: string[],
    input: Readonly<Record<string, unknown>>,
): void {
    const around = parseCount(input.context, "context", 0, MAX_CONTEXT_LINES);
    if (around > 0) {
        args.push("--context", String(around));
        return;
    }
    const before = parseCount(
        input.before_context,
        "before_context",
        0,
        MAX_CONTEXT_LINES,
    );
    const after = parseCount(
        input.after_context,
        "after_context",
        0,
        MAX_CONTEXT_LINES,
    );
    if (before > 0) {
        args.push("--before-context", String(before));
    }
    if (after > 0) {
        args.push("--after-context", String(after));
    }
}

type StopReason = "aborted" | "timeout" | "scan_limit";

export async function runRipgrep(
    args: string[],
    maxResults: number,
    offset: number,
    signal: AbortSignal,
    timeoutMs = SEARCH_TIMEOUT_MS,
    cwd?: string,
    launch?: readonly string[],
): Promise<ToolOutput> {
    signal.throwIfAborted();
    // `launch` runs rg somewhere else, such as inside the Airlock VM: it is
    // the argv prefix that takes the rg argv after it.
    const binary = launch === undefined ? findRipgrep() : "rg";
    if (binary === null) {
        return { kind: "output", output: ripgrepNotFoundMessage(), isError: true };
    }

    const subprocess = spawnRipgrep(
        launch === undefined ? [binary, ...args.slice(1)] : [...launch, ...args],
        cwd,
    );
    if (subprocess === null) {
        return { kind: "output", output: ripgrepNotFoundMessage(), isError: true };
    }

    let stopReason: StopReason | undefined;
    let interrupt!: (reason: StopReason) => void;
    const interrupted = new Promise<StopReason>((resolve) => {
        interrupt = (reason) => {
            if (stopReason === undefined) {
                stopReason = reason;
                resolve(reason);
            }
        };
    });
    const output = new SearchLines(maxResults + offset, () => interrupt("scan_limit"));
    const errors = new ErrorLines();
    const stdout = subprocess.stdout.getReader();
    const stderr = subprocess.stderr.getReader();
    const onAbort = (): void => interrupt("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    const timer = setTimeout(() => interrupt("timeout"), timeoutMs);
    const finished = Promise.all([
        drainLines(stdout, output, () => stopReason !== undefined),
        drainLines(stderr, errors, () => stopReason !== undefined),
        subprocess.exited,
    ]).then(([, , exitCode]) => ({ kind: "finished" as const, exitCode }));

    try {
        const outcome = await Promise.race([
            finished,
            interrupted.then((reason) => ({ kind: "stopped" as const, reason })),
        ]);
        if (outcome.kind === "stopped") {
            cancelReader(stdout);
            cancelReader(stderr);
            terminateRipgrep(subprocess);
            errors.finish();
            const collected = output.snapshot(true);
            const result = collected.total === 0
                ? ""
                : formatResults(collected, maxResults, offset, outcome.reason);
            const diagnostic = formatErrors(errors, true);
            if (outcome.reason === "aborted") {
                return {
                    kind: "output",
                    output: [result || "(no output)", diagnostic, "Search stopped; results are partial."]
                        .filter(Boolean).join("\n"),
                    isError: true,
                };
            }
            if (outcome.reason === "timeout") {
                return searchTimeout(result, diagnostic);
            }
            return {
                kind: "output",
                output: [formatResults(collected, maxResults, offset), diagnostic]
                    .filter(Boolean).join("\n"),
                isError: false,
            };
        }

        output.finish();
        errors.finish();
        const collected = output.snapshot(false);
        if (outcome.exitCode > 1 && collected.total === 0) {
            return {
                kind: "output",
                output: errors.details() || `rg exited with code ${outcome.exitCode}`,
                isError: true,
            };
        }
        const diagnostic = outcome.exitCode > 1 && errors.total === 0
            ? `Search failed (rg exited with code ${outcome.exitCode} without error details); results may be partial.`
            : formatErrors(errors, false);
        return {
            kind: "output",
            output: [formatResults(collected, maxResults, offset), diagnostic]
                .filter(Boolean).join("\n"),
            isError: false,
        };
    } catch (error) {
        cancelReader(stdout);
        cancelReader(stderr);
        terminateRipgrep(subprocess);
        throw error;
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
    }
}

interface CollectedLines {
    readonly lines: readonly string[];
    readonly total: number;
    readonly stopped: boolean;
    readonly longLines: number;
}

class LineBuffer {
    private pending = "";
    private long = false;
    private hasText = false;
    private halted = false;
    private readonly decoder = new TextDecoder("utf-8");

    constructor(private readonly take: (line: string, long: boolean) => boolean | void) {}

    push(bytes: Uint8Array): void {
        this.append(this.decoder.decode(bytes, { stream: true }));
    }

    finish(): void {
        if (this.halted) return;
        this.append(this.decoder.decode());
        if (this.hasText && !this.halted) this.emit();
    }

    private append(text: string): void {
        let start = 0;
        while (start < text.length && !this.halted) {
            const newline = text.indexOf("\n", start);
            const end = newline === -1 ? text.length : newline;
            const room = MAX_LINE_BYTES - this.pending.length;
            if (end > start) {
                this.hasText = true;
                this.pending += text.slice(start, Math.min(end, start + room));
                if (end - start > room) this.long = true;
            }
            if (newline === -1) break;
            if (this.hasText) this.emit();
            start = newline + 1;
        }
    }

    private emit(): void {
        const long = this.long || Buffer.byteLength(this.pending, "utf8") > MAX_LINE_BYTES;
        this.halted = this.take(long ? truncateBytes(this.pending, MAX_LINE_BYTES) : this.pending, long) === false;
        this.pending = "";
        this.long = false;
        this.hasText = false;
    }
}

class SearchLines {
    private readonly lines: string[] = [];
    private retainedBytes = 0;
    private total = 0;
    private longLines = 0;
    private readonly buffer = new LineBuffer((line, long) => {
        this.total += 1;
        if (this.lines.length < this.wanted && this.retainedBytes < MAX_TOTAL_BYTES) {
            const bounded = long ? `${redactCutEnd(line)} [vera] line truncated` : line;
            this.lines.push(bounded);
            this.retainedBytes += Buffer.byteLength(bounded, "utf8") + 1;
            if (long) this.longLines += 1;
        }
        if (this.total >= MAX_SCANNED_LINES) {
            this.stop();
            return false;
        }
        return true;
    });

    constructor(private readonly wanted: number, private readonly stop: () => void) {}
    push(bytes: Uint8Array): void { this.buffer.push(bytes); }
    finish(): void { this.buffer.finish(); }
    snapshot(stopped: boolean): CollectedLines {
        return { lines: this.lines, total: this.total, stopped, longLines: this.longLines };
    }
}

class ErrorLines {
    private readonly lines: string[] = [];
    private readonly full = new ErrorDetails();
    private retainedBytes = 0;
    total = 0;
    private readonly buffer = new LineBuffer((line, long) => {
        this.total += 1;
        if (this.lines.length < MAX_ERROR_LINES && this.retainedBytes < MAX_ERROR_BYTES) {
            const remaining = MAX_ERROR_BYTES - this.retainedBytes;
            const bounded = truncateBytes(line, remaining);
            this.lines.push(long || bounded !== line ? `${redactCutEnd(bounded)} [truncated]` : bounded);
            this.retainedBytes += Buffer.byteLength(bounded, "utf8") + 1;
        }
    });

    push(bytes: Uint8Array): void {
        this.buffer.push(bytes);
        this.full.push(bytes);
    }

    finish(): void {
        this.buffer.finish();
        this.full.finish();
    }

    details(): string { return this.full.text(); }

    summary(): string {
        const omitted = this.total - this.lines.length;
        return [this.lines.join("\n").trim(), omittedLines(omitted)]
            .filter(Boolean).join("\n");
    }
}

class ErrorDetails {
    private readonly decoder = new TextDecoder("utf-8");
    private retained = "";
    private retainedBytes = 0;
    private completedLines = 0;
    private hasPartialLine = false;
    private byteTruncated = false;

    push(bytes: Uint8Array): void {
        this.append(this.decoder.decode(bytes, { stream: true }));
    }

    finish(): void {
        this.append(this.decoder.decode());
    }

    text(): string {
        const totalLines = this.completedLines + (this.hasPartialLine ? 1 : 0);
        const omitted = omittedLines(Math.max(0, totalLines - MAX_ERROR_DETAIL_LINES));
        const retained = this.byteTruncated ? redactCutEnd(this.retained.trim()) : this.retained.trim();
        let note = [omitted, this.byteTruncated ? "(error text truncated at 8 KiB)" : ""]
            .filter(Boolean).join("\n");
        if (note.length === 0) return retained;
        if (!this.byteTruncated && Buffer.byteLength(retained, "utf8") + Buffer.byteLength(note, "utf8") + 1 > MAX_ERROR_BYTES) {
            note = [omitted, "(error text truncated at 8 KiB)"].filter(Boolean).join("\n");
        }
        const limit = MAX_ERROR_BYTES - Buffer.byteLength(note, "utf8") - 1;
        const bounded = Buffer.byteLength(retained, "utf8") > limit
            ? redactCutEnd(truncateBytes(retained, limit)).trimEnd()
            : retained;
        return [bounded, note].filter(Boolean).join("\n");
    }

    private append(text: string): void {
        let start = 0;
        while (start < text.length) {
            const newline = text.indexOf("\n", start);
            if (newline === -1) {
                const part = text.slice(start);
                this.retain(part);
                if (part.length > 0) this.hasPartialLine = true;
                return;
            }
            this.retain(text.slice(start, newline + 1));
            this.completedLines += 1;
            this.hasPartialLine = false;
            start = newline + 1;
        }
    }

    private retain(text: string): void {
        if (this.completedLines >= MAX_ERROR_DETAIL_LINES || this.byteTruncated) return;
        const remaining = MAX_ERROR_BYTES - this.retainedBytes;
        const size = Buffer.byteLength(text, "utf8");
        const bounded = size > remaining ? truncateBytes(text, remaining) : text;
        this.retained += bounded;
        this.retainedBytes += Buffer.byteLength(bounded, "utf8");
        if (size > remaining) this.byteTruncated = true;
    }
}

function omittedLines(count: number): string {
    if (count === 0) return "";
    return `(${count} additional error line${count === 1 ? "" : "s"} omitted)`;
}

interface ByteReader {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel(): Promise<void>;
    releaseLock(): void;
}

async function drainLines(
    reader: ByteReader,
    lines: SearchLines | ErrorLines,
    stopped: () => boolean,
): Promise<void> {
    try {
        while (!stopped()) {
            const { done, value } = await reader.read();
            if (done || value === undefined || stopped()) break;
            lines.push(value);
        }
    } finally {
        reader.releaseLock();
    }
}

function cancelReader(reader: ByteReader): void {
    void reader.cancel().catch(() => undefined);
}

function terminateRipgrep(subprocess: NonNullable<ReturnType<typeof spawnRipgrep>>): void {
    try { subprocess.kill("SIGKILL"); } catch {}
    subprocess.unref();
}

function searchTimeout(result = "", diagnostic = ""): ToolOutput {
    return {
        kind: "output",
        output: [result, diagnostic, "Search stopped at the 60 second limit; results are partial. Narrow the path and try again."]
            .filter(Boolean).join("\n"),
        isError: result.length === 0,
    };
}

function formatErrors(errors: ErrorLines, partial: boolean): string {
    if (errors.total === 0) return "";
    const count = `${partial ? "At least " : ""}${errors.total} search error line`
        + `${errors.total === 1 ? "" : "s"}`;
    return `${count} (results may be partial):\n${errors.summary()}`;
}

function truncateBytes(line: string, limit: number): string {
    return new TextDecoder("utf-8")
        .decode(Buffer.from(line, "utf8").subarray(0, limit))
        .replace(/\uFFFD+$/, "");
}

function spawnRipgrep(args: string[], cwd?: string) {
    try {
        return Bun.spawn(args, { stdout: "pipe", stderr: "pipe", ...backgroundWindowsSpawnOptions(), cwd });
    } catch (error) {
        if (isMissingBinaryError(error)) {
            return null;
        }
        throw error;
    }
}

function formatResults(
    collected: CollectedLines,
    maxResults: number,
    offset: number,
    stopReason?: StopReason,
): string {
    const lines = collected.lines;
    const total = collected.stopped
        ? `${collected.total}+`
        : `${collected.total}`;
    const note = collected.longLines === 0
        ? ""
        : `\n(${collected.longLines} long line`
            + `${collected.longLines === 1 ? "" : "s"} cut to `
            + `${MAX_LINE_BYTES} bytes)`;
    if (collected.total === 0) {
        return "(no matches)";
    }
    if (lines.length <= offset) {
        return `(no results at offset ${offset}; ${total} total)`;
    }
    const shown = lines.slice(offset, offset + maxResults);
    const end = offset + shown.length;
    if (offset === 0 && end >= collected.total && !collected.stopped) {
        return `${shown.join("\n")}${note}`;
    }
    const pagingHint = stopReason === "aborted" || stopReason === "timeout"
        ? ""
        : `; pass offset=${end} for more`;
    return `${shown.join("\n")}\n(showing ${offset + 1}-${end} of `
        + `${total}${pagingHint})${note}`;
}

function parseOutputMode(value: unknown): OutputMode {
    if (value === undefined) {
        return "files_with_matches";
    }
    if (typeof value === "string" && isOutputMode(value)) {
        return value;
    }
    throw new Error(
        `grep tool output_mode must be one of ${OUTPUT_MODES.join(", ")}`,
    );
}

function isOutputMode(value: string): value is OutputMode {
    return (OUTPUT_MODES as readonly string[]).includes(value);
}

function parseMaxResults(value: unknown): number {
    if (value === undefined) {
        return DEFAULT_MAX_RESULTS;
    }
    if (
        typeof value !== "number"
        || !Number.isInteger(value)
        || value < 1
    ) {
        throw new Error("grep tool max_results must be a positive integer");
    }
    return Math.min(value, MAX_RESULTS_CAP);
}

function parseCount(
    value: unknown,
    field: string,
    min: number,
    max: number,
): number {
    if (value === undefined) {
        return min;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
        throw new Error(
            `grep tool ${field} must be an integer of at least ${min}`,
        );
    }
    return Math.min(value, max);
}

function isMissingBinaryError(value: unknown): boolean {
    return value instanceof Error
        && "code" in value
        && (value as { code?: unknown }).code === "ENOENT";
}

export function grepRequiredString(
    input: Readonly<Record<string, unknown>>,
    field: string,
): string {
    const value = input[field];
    if (typeof value !== "string" || value.length === 0) {
        throw new Error(`grep tool requires a non-empty string ${field}`);
    }
    return value;
}

function workspacePath(
    input: Readonly<Record<string, unknown>>,
    field: string,
): string {
    const value = input[field];
    if (typeof value !== "string") {
        throw new Error(`grep tool requires a string ${field}`);
    }
    return value || ".";
}

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import { isCompiledRelease } from "../release/runtime-path.ts";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";
import {
    MAX_MODEL_DETAILS_BYTES,
    MAX_MODEL_DOCUMENT_BYTES,
    parseStoredModelProviders,
    type ModelPriceProviders,
} from "./model-details.ts";

const STDERR_TAIL_CHARS = 2_000;

export type ProjectionOutcome =
    | { readonly kind: "providers"; readonly providers: ModelPriceProviders }
    | { readonly kind: "refusal"; readonly refusal: string };

export async function projectResponseBody(
    response: Response,
    sources: readonly string[],
    signal: AbortSignal,
): Promise<ProjectionOutcome> {
    const declaredLength = response.headers.get("content-length");
    if (declaredLength !== null && /^\d+$/.test(declaredLength)
        && Number(declaredLength) > MAX_MODEL_DOCUMENT_BYTES) {
        return { kind: "refusal", refusal: "model price list is too large" };
    }
    const worker = startProjectionWorker(sources);
    const abort = () => worker.child.kill("SIGKILL");
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    try {
        let bytes = 0;
        if (response.body !== null) {
            const reader = response.body.getReader();
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    bytes += value.byteLength;
                    if (bytes > MAX_MODEL_DOCUMENT_BYTES) {
                        await reader.cancel().catch(() => undefined);
                        worker.child.kill("SIGKILL");
                        return { kind: "refusal", refusal: "model price list is too large" };
                    }
                    await writeChildInput(worker.child.stdin, value);
                }
            } finally {
                reader.releaseLock();
            }
        }
        worker.child.stdin.end();
        return await worker.result;
    } catch (error) {
        worker.child.kill("SIGKILL");
        return { kind: "refusal", refusal: errorMessage(error, "model price fetch failed") };
    } finally {
        signal.removeEventListener("abort", abort);
    }
}

interface ProjectionWorker {
    readonly child: ChildProcessWithoutNullStreams;
    readonly result: Promise<ProjectionOutcome>;
}

function startProjectionWorker(sources: readonly string[]): ProjectionWorker {
    const entry = isCompiledRelease()
        ? "--vera-role=model-details"
        : fileURLToPath(new URL("./model-details-worker.ts", import.meta.url));
    const child = spawn(process.execPath, [entry, ...sources], {
        argv0: "vera-model-details",
        stdio: ["pipe", "pipe", "pipe"],
        ...backgroundWindowsSpawnOptions(),
    });
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = "";
    let outputTooLarge = false;
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (chunk: Buffer) => {
        if (outputTooLarge) return;
        stdoutBytes += chunk.byteLength;
        if (stdoutBytes > MAX_MODEL_DETAILS_BYTES + 1_024) {
            outputTooLarge = true;
            child.kill("SIGKILL");
            return;
        }
        stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_CHARS);
    });
    const result = new Promise<ProjectionOutcome>((resolveResult) => {
        child.once("error", (error) => {
            resolveResult({ kind: "refusal", refusal: error.message });
        });
        child.once("close", (code, signal) => {
            if (outputTooLarge) {
                resolveResult({ kind: "refusal", refusal: "model price list projection is too large" });
                return;
            }
            if (code !== 0) {
                const detail = stderr.trim();
                resolveResult({
                    kind: "refusal",
                    refusal: detail === ""
                        ? `model price list parser exited with ${signal ?? `code ${code}`}`
                        : detail,
                });
                return;
            }
            resolveResult(parseWorkerOutput(
                Buffer.concat(stdout).toString("utf8"),
                sources,
            ));
        });
    });
    return { child, result };
}

function parseWorkerOutput(output: string, sources: readonly string[]): ProjectionOutcome {
    let parsed: Record<string, unknown> | undefined;
    try {
        parsed = asRecord(JSON.parse(output));
    } catch {
        parsed = undefined;
    }
    if (parsed === undefined || parsed.ok !== true) {
        const error = parsed?.error;
        return {
            kind: "refusal",
            refusal: typeof error === "string" && error.length > 0
                ? error.slice(0, 1_000)
                : "model price data parse failed",
        };
    }
    const providers = parseStoredModelProviders(parsed.providers, sources);
    if (providers === undefined) {
        return { kind: "refusal", refusal: "model price list had no usable prices" };
    }
    return { kind: "providers", providers };
}

function writeChildInput(stream: Writable, chunk: Uint8Array): Promise<void> {
    return new Promise((resolveWrite, rejectWrite) => {
        let settled = false;
        const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            stream.off("error", onError);
            stream.off("close", onClose);
            if (error === undefined) resolveWrite();
            else rejectWrite(error);
        };
        const onError = (error: Error) => finish(error);
        const onClose = () => finish(new Error("model price parser closed before input ended"));
        stream.once("error", onError);
        stream.once("close", onClose);
        stream.write(chunk, (error?: Error | null) => {
            finish(error ?? undefined);
        });
    });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function errorMessage(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
}

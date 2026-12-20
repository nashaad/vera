import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { isCompiledRelease } from "../../src/release/runtime-path.ts";
import { backgroundWindowsSpawnOptions } from "../../src/windows-background-spawn.ts";
import { voiceModelDefinition, voiceModelStatus } from "./models.ts";
import { MAX_VOICE_AUDIO_SECONDS, type VoiceTranscriptionFailure } from "./protocol.ts";
import { WavFormatError, probeWav } from "./wav.ts";
import type { TranscribeWorkerTask } from "./worker-task.ts";

// Keep the marker in step with transcribe-worker.ts without importing the
// worker (and its native require) into the host.
const RESULT_MARKER = "__VERA_TRANSCRIBE_RESULT__";
const WORKER_ENTRY = fileURLToPath(new URL("./transcribe-worker.ts", import.meta.url));
const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const STDERR_TAIL_CHARS = 2_000;

export type VoiceTranscriptionOutcome =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: VoiceTranscriptionFailure; readonly detail?: string };

export interface TranscribeVoiceOptions {
    readonly storageRoot: string;
    readonly modelId: string;
    readonly audio: Uint8Array;
    readonly keyterms?: readonly string[];
    readonly threads?: number;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
}

// Runs one dictation through a short-lived worker that loads the local model,
// decodes the WAV and exits. The extension keeps no model in memory between calls.
export async function transcribeVoiceAudio(options: TranscribeVoiceOptions): Promise<VoiceTranscriptionOutcome> {
    const model = voiceModelDefinition(options.modelId);
    if (model === undefined) return { ok: false, reason: "unknown_model" };
    if (!voiceModelStatus(options.storageRoot, model.id)?.installed) return { ok: false, reason: "model_missing" };
    try {
        const probe = probeWav(options.audio);
        if (probe.frames / probe.sampleRate > MAX_VOICE_AUDIO_SECONDS) {
            return { ok: false, reason: "audio_too_long" };
        }
    } catch (error) {
        if (error instanceof WavFormatError) return { ok: false, reason: "invalid_audio" };
        throw error;
    }
    options.signal?.throwIfAborted();
    return await runWorker(options);
}

function runWorker(options: TranscribeVoiceOptions): Promise<VoiceTranscriptionOutcome> {
    return new Promise((resolve) => {
        const entry = isCompiledRelease() ? "--vera-role=voice-transcribe" : WORKER_ENTRY;
        const child = spawn(process.execPath, [entry], {
            argv0: "vera-transcribe",
            stdio: ["pipe", "pipe", "pipe"],
            ...backgroundWindowsSpawnOptions(),
        });
        const stdout: Buffer[] = [];
        let stdoutBytes = 0;
        let stderr = "";
        let killedForOutput = false;
        let timedOut = false;
        let settled = false;
        const finish = (outcome: VoiceTranscriptionOutcome): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            options.signal?.removeEventListener("abort", onAbort);
            resolve(outcome);
        };
        const kill = (): void => {
            child.kill("SIGKILL");
        };
        const timer = setTimeout(() => {
            timedOut = true;
            kill();
        }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        const onAbort = (): void => kill();
        options.signal?.addEventListener("abort", onAbort, { once: true });
        child.stdin.on("error", () => undefined);
        child.stdout.on("data", (chunk: Buffer) => {
            stdoutBytes += chunk.byteLength;
            if (stdoutBytes > MAX_STDOUT_BYTES) {
                killedForOutput = true;
                kill();
                return;
            }
            stdout.push(chunk);
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_CHARS);
        });
        child.once("error", (error) => {
            finish({ ok: false, reason: "transcription_failed", detail: error.message });
        });
        child.once("close", (code, signal) => {
            if (timedOut) {
                finish({ ok: false, reason: "transcription_failed", detail: "timed out" });
                return;
            }
            if (options.signal?.aborted) {
                finish({ ok: false, reason: "transcription_failed", detail: "cancelled" });
                return;
            }
            if (killedForOutput) {
                finish({ ok: false, reason: "transcription_failed", detail: "worker output too large" });
                return;
            }
            const parsed = parseWorkerResult(Buffer.concat(stdout).toString("utf8"));
            if (parsed !== undefined) {
                finish(parsed);
                return;
            }
            finish({
                ok: false,
                reason: "transcription_failed",
                detail: stderr.trim() || `worker exited with ${signal ?? `code ${code}`}`,
            });
        });
        const task: TranscribeWorkerTask = {
            storage: options.storageRoot,
            model_id: options.modelId,
            ...(options.keyterms === undefined ? {} : { keyterms: options.keyterms }),
            ...(options.threads === undefined ? {} : { threads: options.threads }),
        };
        child.stdin.write(`${JSON.stringify(task)}\n`);
        child.stdin.write(Buffer.from(options.audio.buffer, options.audio.byteOffset, options.audio.byteLength));
        child.stdin.end();
    });
}

export function parseWorkerResult(stdout: string): VoiceTranscriptionOutcome | undefined {
    const withNewline = `\n${RESULT_MARKER}\n`;
    const index = stdout.lastIndexOf(withNewline);
    const start = index >= 0
        ? index + withNewline.length
        : stdout.startsWith(`${RESULT_MARKER}\n`) ? RESULT_MARKER.length + 1 : -1;
    if (start < 0) return undefined;
    const line = stdout.slice(start).split("\n", 1)[0] ?? "";
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (record.ok === true && typeof record.text === "string") return { ok: true, text: record.text };
    if (record.ok === false) {
        return {
            ok: false,
            reason: "transcription_failed",
            ...(typeof record.error === "string" ? { detail: record.error } : {}),
        };
    }
    return undefined;
}

import { cpus } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

import { voiceModelDirectoryIn } from "../profile-paths.ts";
import { voiceModelDefinition } from "./models.ts";
import { decodeWav } from "./wav.ts";
import type { TranscribeWorkerTask } from "./worker-task.ts";

// sherpa-onnx-node ships prebuilt native addons per platform and no type
// declarations; this is the slice of its API the worker uses.
interface SherpaStream {
    acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void;
}
interface SherpaRecognizer {
    createStream(hotwords?: string): SherpaStream;
    decode(stream: SherpaStream): void;
    getResult(stream: SherpaStream): { readonly text?: string };
}
interface SherpaModule {
    OfflineRecognizer: new (config: unknown) => SherpaRecognizer;
}

const RESULT_MARKER = "__VERA_TRANSCRIBE_RESULT__";
const MAX_KEYTERMS = 100;
const MAX_KEYTERM_CHARS = 64;

export async function runTranscribeWorker(): Promise<void> {
    try {
        const input = await readStdin();
        const newline = input.indexOf(0x0a);
        if (newline < 0) throw new Error("transcribe worker input is missing the task line");
        const task = JSON.parse(input.subarray(0, newline).toString("utf8")) as TranscribeWorkerTask;
        const text = transcribe(task, input.subarray(newline + 1));
        writeResult({ ok: true, text });
    } catch (error) {
        writeResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
}

function transcribe(task: TranscribeWorkerTask, audio: Buffer): string {
    const model = voiceModelDefinition(task.model_id);
    if (model === undefined) throw new Error(`unknown voice model: ${task.model_id}`);
    if (model.engine !== "nemo_transducer") throw new Error(`unsupported voice model engine: ${model.engine}`);
    const directory = voiceModelDirectoryIn(task.home, model.id);
    const wav = decodeWav(audio);
    const hotwords = hotwordsFromKeyterms(task.keyterms);
    const threads = Math.max(1, Math.min(8, task.threads ?? Math.max(1, Math.min(4, cpus().length - 1))));
    const require = createRequire(import.meta.url);
    const sherpa = require("sherpa-onnx-node") as SherpaModule;
    const useHotwords = hotwords.length > 0;
    const config = {
        featConfig: { sampleRate: 16000, featureDim: 80 },
        modelConfig: {
            transducer: {
                encoder: join(directory, "encoder.int8.onnx"),
                decoder: join(directory, "decoder.int8.onnx"),
                joiner: join(directory, "joiner.int8.onnx"),
            },
            tokens: join(directory, "tokens.txt"),
            numThreads: threads,
            provider: "cpu",
            debug: 0,
            modelType: "nemo_transducer",
            ...(useHotwords ? { modelingUnit: "bpe", bpeVocab: join(directory, "bpe.vocab") } : {}),
        },
        decodingMethod: useHotwords ? "modified_beam_search" : "greedy_search",
        ...(useHotwords ? { maxActivePaths: 4, hotwordsScore: 2.0 } : {}),
    };
    const recognizer = new sherpa.OfflineRecognizer(config);
    const stream = recognizer.createStream(hotwords || undefined);
    stream.acceptWaveform({ sampleRate: wav.sampleRate, samples: wav.samples });
    recognizer.decode(stream);
    return (recognizer.getResult(stream).text ?? "").trim();
}

export function hotwordsFromKeyterms(keyterms: readonly string[] | undefined): string {
    if (keyterms === undefined || keyterms.length === 0) return "";
    const terms: string[] = [];
    for (const raw of keyterms.slice(0, MAX_KEYTERMS)) {
        if (typeof raw !== "string") continue;
        const term = raw.replace(/[/\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_KEYTERM_CHARS);
        if (term.length > 0 && !terms.includes(term)) terms.push(term);
    }
    return terms.join("/");
}

async function readStdin(): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
}

function writeResult(value: { readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string }): void {
    process.stdout.write(`\n${RESULT_MARKER}\n${JSON.stringify(value)}\n`);
}

export { RESULT_MARKER };

// In a source checkout the host runs this file directly; the release dispatcher imports it and calls runTranscribeWorker itself.
if (import.meta.main) await runTranscribeWorker();

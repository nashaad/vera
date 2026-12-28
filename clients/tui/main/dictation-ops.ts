import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { audioInputRelativePath } from "../../../extensions/voice/audio-input-path.ts";
import { runtimePath } from "../../../src/release/runtime-path.ts";
import { encodePcm16Wav } from "../../../extensions/voice/wav.ts";
import { renderStatus, showStatusNotice } from "../main.ts";
import type { TuiRuntime } from "./runtime.ts";

const SAMPLE_RATE = 16_000;
const MAX_SECONDS = 300;
const MIN_SECONDS = 0.25;

interface Recording {
    readonly chunks: Uint8Array[];
    readonly finish: () => Promise<number>;
}

let active: Recording | undefined;
let busy = false;

// Ctrl+G in the composer starts recording and the next Ctrl+G stops it, transcribes
// it through the voice extension's local model and inserts the text at the cursor.
export function toggleDictation(rt: TuiRuntime): void {
    if (active !== undefined) {
        void stopAndTranscribe(rt, active);
        return;
    }
    if (busy) return;
    void beginDictation(rt);
}

async function beginDictation(rt: TuiRuntime): Promise<void> {
    const dependencies = rt.dependencies;
    if (dependencies.voiceModels === undefined || dependencies.transcribeVoice === undefined) {
        showStatusNotice(rt, "Voice input is unavailable in this terminal");
        return;
    }
    busy = true;
    setStatus(rt, "Checking the voice model…");
    try {
        const models = await dependencies.voiceModels();
        if (!models.ok) {
            clearStatus(rt);
            showStatusNotice(rt, "Could not read the voice model");
            return;
        }
        if (!models.models.some((model) => model.installed)) {
            const model = models.models[0];
            if (model === undefined || dependencies.installVoiceModel === undefined) {
                clearStatus(rt);
                showStatusNotice(rt, "Download the voice model in the desktop app first");
                return;
            }
            setStatus(rt, "Downloading the voice model… 0%");
            const installed = await dependencies.installVoiceModel(model.id, (percent) => {
                setStatus(rt, `Downloading the voice model… ${percent}%`);
            });
            if (!installed.ok) {
                clearStatus(rt);
                showStatusNotice(rt, "Could not download the voice model");
                return;
            }
        }
        const helper = audioHelperPath();
        if (!existsSync(helper)) {
            clearStatus(rt);
            showStatusNotice(rt, "The terminal audio helper is missing");
            return;
        }
        const helperProcess = Bun.spawn([helper], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
        const helperStdin = helperProcess.stdin;
        const chunks: Uint8Array[] = [];
        const finish = async (): Promise<number> => {
            try {
                helperStdin.end();
            } catch {
                // The helper already exited.
            }
            for await (const chunk of helperProcess.stdout) chunks.push(chunk as Uint8Array);
            return await helperProcess.exited;
        };
        active = { chunks, finish };
        busy = false;
        setStatus(rt, "Recording… press Ctrl+G to stop");
    } catch {
        clearStatus(rt);
        showStatusNotice(rt, "Could not start the microphone");
    } finally {
        if (active === undefined) busy = false;
    }
}

async function stopAndTranscribe(rt: TuiRuntime, recording: Recording): Promise<void> {
    active = undefined;
    busy = true;
    setStatus(rt, "Transcribing…");
    try {
        const code = await recording.finish();
        if (code !== 0) {
            clearStatus(rt);
            showStatusNotice(rt, "Could not record from the microphone");
            return;
        }
        const bytes = concat(recording.chunks);
        const seconds = bytes.byteLength / 2 / SAMPLE_RATE;
        if (seconds < MIN_SECONDS) {
            clearStatus(rt);
            showStatusNotice(rt, "That was too short. Start dictation and speak.");
            return;
        }
        if (seconds > MAX_SECONDS) {
            clearStatus(rt);
            showStatusNotice(rt, "Dictation is limited to 5 minutes.");
            return;
        }
        const samples = new Float32Array(Math.floor(bytes.byteLength / 2));
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
        const wav = encodePcm16Wav(samples, SAMPLE_RATE);
        const result = await rt.dependencies.transcribeVoice!(wav);
        clearStatus(rt);
        if (!result.ok) {
            showStatusNotice(rt, failureMessage(result.reason));
            return;
        }
        const text = result.text.trim();
        if (text.length === 0) return;
        rt.composer.insertComposerText(text);
        rt.renderer.requestRender();
    } catch {
        clearStatus(rt);
        showStatusNotice(rt, "Voice transcription failed. Try again.");
    } finally {
        busy = false;
    }
}

function audioHelperPath(): string {
    const relative = audioInputRelativePath(process.platform, process.arch);
    const checkoutRoot = fileURLToPath(new URL("../../../", import.meta.url));
    return runtimePath(resolve(checkoutRoot, relative), relative);
}

function setStatus(rt: TuiRuntime, message: string): void {
    rt.statusNotice = message;
    rt.statusNoticeVersion += 1;
    renderStatus(rt);
}

function clearStatus(rt: TuiRuntime): void {
    rt.statusNotice = undefined;
    rt.statusNoticeVersion += 1;
    renderStatus(rt);
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

function failureMessage(reason: string): string {
    switch (reason) {
        case "model_missing":
        case "unknown_model":
            return "Download the voice model first.";
        case "invalid_audio":
            return "That recording could not be read. Try again.";
        case "audio_too_long":
            return "Dictation is limited to 5 minutes.";
        case "unavailable":
            return "Voice input is unavailable in this terminal.";
        default:
            return "Voice transcription failed. Try again.";
    }
}

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { encodePcm16Wav } from "../../../../extensions/voice/wav.ts";
import type { VoiceFailureReason, VoiceInstallProgress, VoiceModelsResult, VoiceTranscribeResult } from "../protocol/voice.ts";

export type DictationState = "idle" | "installing" | "recording" | "transcribing";

export interface DictationOptions {
    readonly inputRef: RefObject<HTMLTextAreaElement | null>;
    readonly text: string;
    readonly onText: (text: string) => void;
    readonly onNotice?: (message: string | undefined) => void;
}

export interface DictationController {
    readonly state: DictationState;
    readonly available: boolean;
    readonly progress?: VoiceInstallProgress;
    toggle(): void;
}

const TARGET_SAMPLE_RATE = 16_000;
const MAX_SECONDS = 300;
const MIN_SECONDS = 0.25;

interface Recorder {
    readonly context: AudioContext;
    readonly stream: MediaStream;
    readonly source: MediaStreamAudioSourceNode;
    readonly node: ScriptProcessorNode;
    readonly mute: GainNode;
    readonly chunks: Float32Array[];
    readonly sampleRate: number;
}

// Hold-to-talk is outside the first cut: click starts recording, the next click stops and transcribes.
export function useDictation(options: DictationOptions): DictationController {
    const [state, setState] = useState<DictationState>("idle");
    const [progress, setProgress] = useState<VoiceInstallProgress | undefined>(undefined);
    const recorderRef = useRef<Recorder | undefined>(undefined);
    const stateRef = useRef(state);
    stateRef.current = state;
    const textRef = useRef(options.text);
    textRef.current = options.text;
    const onTextRef = useRef(options.onText);
    onTextRef.current = options.onText;
    const onNoticeRef = useRef(options.onNotice);
    onNoticeRef.current = options.onNotice;
    const inputRef = options.inputRef;
    const bridge = typeof window === "undefined" ? undefined : window.veraDesktop;
    const available = typeof bridge?.voiceModels === "function"
        && typeof bridge.installVoiceModel === "function"
        && typeof bridge.transcribeVoice === "function";

    const report = useCallback((message: string | undefined): void => {
        onNoticeRef.current?.(message);
    }, []);

    const discardRecorder = useCallback((): void => {
        const recorder = recorderRef.current;
        recorderRef.current = undefined;
        if (recorder === undefined) return;
        try {
            recorder.node.onaudioprocess = null;
            recorder.source.disconnect();
            recorder.node.disconnect();
            recorder.mute.disconnect();
        } catch {
            // Already torn down.
        }
        for (const track of recorder.stream.getTracks()) track.stop();
        void recorder.context.close().catch(() => undefined);
    }, []);

    const finishRecording = useCallback(async (): Promise<void> => {
        const recorder = recorderRef.current;
        if (recorder === undefined) {
            setState("idle");
            return;
        }
        discardRecorder();
        const total = recorder.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const seconds = total / recorder.sampleRate;
        if (seconds > MAX_SECONDS) {
            report("Dictation is limited to 5 minutes.");
            setState("idle");
            return;
        }
        if (seconds < MIN_SECONDS) {
            report("That was too short. Start dictation and speak.");
            setState("idle");
            return;
        }
        const samples = new Float32Array(total);
        let offset = 0;
        for (const chunk of recorder.chunks) {
            samples.set(chunk, offset);
            offset += chunk.length;
        }
        const resampled = resample(samples, recorder.sampleRate, TARGET_SAMPLE_RATE);
        const wav = encodePcm16Wav(resampled, TARGET_SAMPLE_RATE);
        setState("transcribing");
        report(undefined);
        let result: VoiceTranscribeResult;
        try {
            result = await window.veraDesktop.transcribeVoice!(wav);
        } catch {
            report("Voice transcription failed. Try again.");
            setState("idle");
            return;
        }
        if (!result.ok) {
            report(failureMessage(result.reason));
            setState("idle");
            return;
        }
        const transcript = result.text.trim();
        if (transcript.length > 0) insertAtCursor(inputRef.current, textRef.current, transcript, (next) => onTextRef.current(next));
        report(undefined);
        setState("idle");
    }, [discardRecorder, inputRef, report]);

    const startRecording = useCallback(async (): Promise<void> => {
        if (typeof navigator === "undefined" || navigator.mediaDevices?.getUserMedia === undefined) {
            report("No microphone is available.");
            return;
        }
        let stream: MediaStream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({
                audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
        } catch (error) {
            report(microphoneMessage(error));
            return;
        }
        try {
            const context = new AudioContext();
            if (context.state === "suspended") await context.resume().catch(() => undefined);
            const source = context.createMediaStreamSource(stream);
            // The renderer CSP forbids blob: worklet modules, so capture goes through a script processor.
            const processor = context.createScriptProcessor(4096, 1, 1);
            const mute = context.createGain();
            mute.gain.value = 0;
            const chunks: Float32Array[] = [];
            processor.onaudioprocess = (event: AudioProcessingEvent) => {
                chunks.push(event.inputBuffer.getChannelData(0).slice(0));
            };
            source.connect(processor);
            processor.connect(mute);
            mute.connect(context.destination);
            recorderRef.current = { context, stream, source, node: processor, mute, chunks, sampleRate: context.sampleRate };
            report(undefined);
            setState("recording");
        } catch {
            for (const track of stream.getTracks()) track.stop();
            report("Could not start the microphone.");
        }
    }, [report]);

    const begin = useCallback(async (): Promise<void> => {
        const desktop = window.veraDesktop;
        if (desktop?.voiceModels === undefined || desktop.transcribeVoice === undefined) {
            report("Voice input is available in the desktop app.");
            return;
        }
        let models: VoiceModelsResult;
        try {
            models = await desktop.voiceModels();
        } catch {
            report("Could not read the voice model.");
            return;
        }
        if (!models.ok) {
            report(models.reason);
            return;
        }
        const installed = models.models.find((model) => model.installed);
        if (installed === undefined) {
            const model = models.models[0];
            if (model === undefined || desktop.installVoiceModel === undefined) {
                report("Download a voice model first.");
                return;
            }
            setState("installing");
            setProgress({ percent: 0, bytesDone: 0, bytesTotal: 0, file: "" });
            report("Downloading the voice model… 0% (this happens once)");
            let installedResult: Awaited<ReturnType<typeof desktop.installVoiceModel>>;
            try {
                installedResult = await desktop.installVoiceModel(model.id, (update) => {
                    setProgress(update);
                    report(`Downloading the voice model… ${downloadProgressLabel(update)}`);
                });
            } catch {
                report("Could not download the voice model.");
                setProgress(undefined);
                setState("idle");
                return;
            }
            if (!installedResult.ok) {
                report(installedResult.reason === "unknown_model"
                    ? "The voice model is unavailable."
                    : "Could not download the voice model.");
                setProgress(undefined);
                setState("idle");
                return;
            }
            setProgress(undefined);
        }
        await startRecording();
    }, [report, startRecording]);

    const toggle = useCallback((): void => {
        if (stateRef.current === "recording") {
            void finishRecording();
            return;
        }
        if (stateRef.current !== "idle") return;
        void begin();
    }, [begin, finishRecording]);

    useEffect(() => () => discardRecorder(), [discardRecorder]);

    return { state, available, toggle, ...(progress === undefined ? {} : { progress }) };
}

function downloadProgressLabel(progress: VoiceInstallProgress): string {
    if (progress.bytesTotal <= 0) return `${progress.percent}%`;
    return `${progress.percent}% (${megabytes(progress.bytesDone)} of ${megabytes(progress.bytesTotal)})`;
}

function megabytes(bytes: number): string {
    return `${Math.round(bytes / 1_000_000)} MB`;
}

function insertAtCursor(
    textarea: HTMLTextAreaElement | null,
    text: string,
    insert: string,
    onText: (next: string) => void,
): void {
    const start = textarea?.selectionStart ?? text.length;
    const end = textarea?.selectionEnd ?? start;
    const next = text.slice(0, start) + insert + text.slice(end);
    onText(next);
    const cursor = start + insert.length;
    requestAnimationFrame(() => {
        if (textarea === null) return;
        textarea.focus();
        textarea.setSelectionRange(cursor, cursor);
    });
}

function resample(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (fromRate === toRate) return samples;
    const ratio = fromRate / toRate;
    const length = Math.max(1, Math.round(samples.length / ratio));
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
        const position = i * ratio;
        const lower = Math.floor(position);
        const fraction = position - lower;
        const a = samples[lower] ?? 0;
        const b = samples[lower + 1] ?? a;
        out[i] = a + (b - a) * fraction;
    }
    return out;
}

function microphoneMessage(error: unknown): string {
    const name = error instanceof Error || (typeof error === "object" && error !== null)
        ? (error as { readonly name?: unknown }).name
        : undefined;
    if (name === "NotAllowedError" || name === "SecurityError") {
        return "Microphone access is denied. Allow Vera to use the microphone in system settings.";
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found.";
    return "Could not start the microphone.";
}

function failureMessage(reason: VoiceFailureReason): string {
    switch (reason) {
        case "model_missing":
        case "unknown_model":
            return "Download a voice model first.";
        case "invalid_audio":
            return "That recording could not be read. Try again.";
        case "audio_too_long":
            return "Dictation is limited to 5 minutes.";
        case "unavailable":
            return "Voice input is available in the desktop app.";
        case "transcription_failed":
        default:
            return "Voice transcription failed. Try again.";
    }
}

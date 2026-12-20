import { randomUUID } from "node:crypto";

import type { VeraExtensionApi } from "../../src/sdk/extensions.ts";
import type { JsonValue } from "../../src/sdk/json.ts";
import { installVoiceModel, VoiceModelInstallError } from "./model-install.ts";
import { defaultVoiceModelId, voiceModelDefinition, voiceModelStatus, voiceModelStatuses } from "./models.ts";
import {
    parseVoiceInstallPayload,
    parseVoiceInstallStatusPayload,
    parseVoiceTranscribePayload,
    parseVoiceTranscribeStatusPayload,
    type VoiceInstallStatusAnswer,
    type VoiceModelInstallProgress,
    type VoiceTranscriptionFailure,
} from "./protocol.ts";
import { VOICE_REQUESTS } from "./request-names.ts";
import { transcribeVoiceAudio, type VoiceTranscriptionOutcome } from "./transcribe.ts";

// Jobs are kept only long enough for one client to poll their answer; the
// oldest finished entries are dropped once the table is full.
const MAX_RETAINED_JOBS = 64;

interface InstallRecord {
    state: "running" | "installed" | "failed";
    reason?: "unknown_model" | "download_failed";
    progress?: VoiceModelInstallProgress;
}

interface TranscribeJob {
    outcome?: VoiceTranscriptionOutcome;
}

export function activate(vera: VeraExtensionApi): void {
    // Read storage lazily so activating the extension creates no directories.
    const storageRoot = (): string => vera.storage.profile;
    const lifetime = new AbortController();
    const installs = new Map<string, InstallRecord>();
    const jobs = new Map<string, TranscribeJob>();

    vera.requests.handle(VOICE_REQUESTS.models, () =>
        asJson({ models: voiceModelStatuses(storageRoot()) }));

    vera.requests.handle(VOICE_REQUESTS.install, (payload) => {
        const parsed = parseVoiceInstallPayload(payload);
        if (parsed === undefined) return asJson({ ok: false, reason: "unknown_model" });
        const model = voiceModelDefinition(parsed.model_id);
        if (model === undefined) return asJson({ ok: false, reason: "unknown_model" });
        const existing = installs.get(model.id);
        if (existing?.state === "running") return asJson({ ok: true });
        const status = voiceModelStatus(storageRoot(), model.id);
        if (existing?.state === "installed" || status?.installed === true) {
            installs.set(model.id, { state: "installed" });
            return asJson({ ok: true });
        }
        const record: InstallRecord = { state: "running" };
        installs.set(model.id, record);
        void installVoiceModel({
            storageRoot: storageRoot(),
            modelId: model.id,
            signal: lifetime.signal,
            onProgress: (progress) => { if (installs.get(model.id) === record) record.progress = progress; },
        })
            .then(
                () => {
                    if (installs.get(model.id) === record) installs.set(model.id, { state: "installed" });
                },
                (error: unknown) => {
                    if (installs.get(model.id) !== record) return;
                    installs.set(model.id, {
                        state: "failed",
                        reason: error instanceof VoiceModelInstallError && error.reason === "unknown_model" ? "unknown_model" : "download_failed",
                    });
                },
            );
        return asJson({ ok: true });
    });

    vera.requests.handle(VOICE_REQUESTS.installStatus, (payload): JsonValue => {
        const parsed = parseVoiceInstallStatusPayload(payload);
        if (parsed === undefined) return asJson({ state: "failed", reason: "unknown_model" });
        const model = voiceModelDefinition(parsed.model_id);
        if (model === undefined) return asJson({ state: "failed", reason: "unknown_model" });
        const record = installs.get(model.id);
        if (record?.state === "failed") {
            const answer: VoiceInstallStatusAnswer = { state: "failed", reason: record.reason ?? "download_failed" };
            return asJson(answer);
        }
        if (record?.state === "running") {
            const answer: VoiceInstallStatusAnswer = { state: "running", ...(record.progress === undefined ? {} : { progress: record.progress }) };
            return asJson(answer);
        }
        const status = voiceModelStatus(storageRoot(), model.id);
        if (record?.state === "installed" && status !== undefined) {
            return asJson({ state: "installed", model: status });
        }
        return asJson({ state: status?.installed === true ? "installed" : "idle", ...(status?.installed === true ? { model: status } : {}) });
    });

    vera.requests.handle(VOICE_REQUESTS.transcribe, (payload) => {
        const parsed = parseVoiceTranscribePayload(payload);
        if (parsed === undefined) return asJson({ ok: false, reason: "invalid_audio" });
        const model = parsed.model_id === undefined
            ? voiceModelDefinition(defaultVoiceModelId())
            : voiceModelDefinition(parsed.model_id);
        if (model === undefined) return asJson({ ok: false, reason: "unknown_model" });
        if (voiceModelStatus(storageRoot(), model.id)?.installed !== true) return asJson({ ok: false, reason: "model_missing" });
        const audio = Buffer.from(parsed.audio_base64, "base64");
        if (audio.byteLength === 0) return asJson({ ok: false, reason: "invalid_audio" });
        const jobId = randomUUID();
        const job: TranscribeJob = {};
        jobs.set(jobId, job);
        pruneJobs(jobs);
        void transcribeVoiceAudio({
            storageRoot: storageRoot(),
            modelId: model.id,
            audio,
            ...(parsed.keyterms === undefined ? {} : { keyterms: parsed.keyterms }),
            signal: lifetime.signal,
        }).then(
            (outcome) => { job.outcome = outcome; },
            () => { job.outcome = { ok: false, reason: "transcription_failed" }; },
        );
        return asJson({ ok: true, job_id: jobId });
    });

    vera.requests.handle(VOICE_REQUESTS.transcribeStatus, (payload) => {
        const parsed = parseVoiceTranscribeStatusPayload(payload);
        const job = parsed === undefined ? undefined : jobs.get(parsed.job_id);
        if (parsed === undefined || job === undefined) return asJson({ state: "unknown" });
        if (job.outcome === undefined) return asJson({ state: "running" });
        jobs.delete(parsed.job_id);
        const failure: VoiceTranscriptionFailure = job.outcome.ok ? "transcription_failed" : job.outcome.reason;
        return job.outcome.ok
            ? asJson({ state: "done", text: job.outcome.text })
            : asJson({ state: "failed", reason: failure });
    });

    vera.onDispose(() => {
        lifetime.abort();
        installs.clear();
        jobs.clear();
    });
}

function pruneJobs(jobs: Map<string, TranscribeJob>): void {
    if (jobs.size <= MAX_RETAINED_JOBS) return;
    for (const [id, job] of jobs) {
        if (jobs.size <= MAX_RETAINED_JOBS) return;
        if (job.outcome !== undefined) jobs.delete(id);
    }
}

function asJson(value: unknown): JsonValue {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
}

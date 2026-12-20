import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startHostServer } from "../../src/host/server.ts";
import { connectHost } from "../../src/host/connection.ts";
import { transcribeVoiceThroughHost, voiceModelsThroughHost } from "../../src/host/voice-client.ts";
import { installVoiceModel, VoiceModelInstallError } from "../../src/transcription/model-install.ts";
import { defaultVoiceModelId, voiceModelStatus } from "../../src/transcription/models.ts";
import { voiceModelDirectoryIn } from "../../src/profile-paths.ts";

const modelId = defaultVoiceModelId();

test("@core voice host answers model status and reports a missing model", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-voice-wire-"));
    const home = join(root, "home");
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({ socketPath, lockPath: join(root, "host.json"), home });
    try {
        const models = await voiceModelsThroughHost(socketPath);
        expect(models.length).toBeGreaterThan(0);
        expect(models[0]!.id).toBe(modelId);
        expect(models[0]!.installed).toBe(false);
        expect(models[0]!.bytes_total).toBeGreaterThan(600_000_000);
        expect(models[0]!.bytes_installed).toBe(0);

        const missing = await transcribeVoiceThroughHost(socketPath, {
            modelId,
            audio: new Uint8Array([1, 2, 3]),
        });
        expect(missing.ok).toBe(false);
        if (!missing.ok) expect(missing.reason).toBe("model_missing");
    } finally {
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core voice transcribe refuses an unparseable request and closes the connection", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-voice-bad-"));
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({ socketPath, lockPath: join(root, "host.json"), home: join(root, "home") });
    try {
        const connection = await connectHost({ socketPath });
        await connection.send({ type: "voice_transcribe", request_id: "r1", model_id: modelId, audio_base64: "" });
        await expect(connection.receive()).rejects.toThrow("host connection closed");
        connection.close();
    } finally {
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core voice model install verifies bytes and leaves no partial file", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-voice-install-"));
    const home = join(root, "home");
    try {
        const fakeFetch = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as unknown as typeof fetch;
        await expect(installVoiceModel({ home, modelId, fetch: fakeFetch }))
            .rejects.toBeInstanceOf(VoiceModelInstallError);
        expect(voiceModelStatus(home, modelId)?.installed).toBe(false);
        expect(existsSync(join(voiceModelDirectoryIn(home, modelId), "encoder.int8.onnx.part"))).toBe(false);
        expect(existsSync(join(voiceModelDirectoryIn(home, modelId), "encoder.int8.onnx"))).toBe(false);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

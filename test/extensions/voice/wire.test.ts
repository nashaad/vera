import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { installVoiceModelThroughHost, transcribeVoiceThroughHost, voiceModelsThroughHost } from "../../../extensions/voice/client.ts";
import { installVoiceModel, VoiceModelInstallError } from "../../../extensions/voice/model-install.ts";
import { defaultVoiceModelId, voiceModelStatus } from "../../../extensions/voice/models.ts";
import { voiceModelDirectoryIn } from "../../../extensions/voice/paths.ts";
import { VOICE_EXTENSION_ID, VOICE_REQUESTS } from "../../../extensions/voice/request-names.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";
import { startHostServer } from "../../../src/host/server.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";

const modelId = defaultVoiceModelId();
const signal = new AbortController().signal;

function voiceExtensionPath(): string {
    const extension = includedExtensions().find((entry) => entry.id === VOICE_EXTENSION_ID);
    if (extension === undefined) throw new Error("vera.voice is not an included extension");
    return extension.path;
}

test("@core voice extension is included and serves its requests through the host", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-voice-registry-"));
    const socketPath = join(root, "host.sock");
    const home = join(root, "home");
    const registry = await startExtensionRegistry({
        extensions: [{ path: voiceExtensionPath(), enabled: true, config: {} }],
        storageRoots: { profile: root, machine: join(root, "machine") },
    });
    const server = await startHostServer({
        socketPath,
        lockPath: join(root, "host.json"),
        home,
        handleExtensionRequest: (extensionId, name, payload, requestSignal) =>
            registry.handleRequest(extensionId, name, payload, requestSignal),
    });
    try {
        expect(registry.extensionIds()).toEqual([VOICE_EXTENSION_ID]);
        const models = await voiceModelsThroughHost(socketPath);
        expect(models.length).toBeGreaterThan(0);
        expect(models[0]!.id).toBe(modelId);
        expect(models[0]!.installed).toBe(false);
        expect(models[0]!.bytes_total).toBeGreaterThan(600_000_000);
        expect(models[0]!.bytes_installed).toBe(0);

        expect(await registry.handleRequest(VOICE_EXTENSION_ID, VOICE_REQUESTS.install, { model_id: "nope" }, signal))
            .toEqual({ ok: false, reason: "unknown_model" });
        expect(await registry.handleRequest(VOICE_EXTENSION_ID, VOICE_REQUESTS.transcribe, { audio_base64: "" }, signal))
            .toEqual({ ok: false, reason: "invalid_audio" });

        const missing = await transcribeVoiceThroughHost(socketPath, {
            modelId,
            audio: new Uint8Array([1, 2, 3]),
        });
        expect(missing.ok).toBe(false);
        if (!missing.ok) expect(missing.reason).toBe("model_missing");
    } finally {
        await server.close();
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core voice model install verifies bytes and leaves no partial file", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-voice-install-"));
    try {
        const fakeFetch = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as unknown as typeof fetch;
        await expect(installVoiceModel({ storageRoot: root, modelId, fetch: fakeFetch }))
            .rejects.toBeInstanceOf(VoiceModelInstallError);
        expect(voiceModelStatus(root, modelId)?.installed).toBe(false);
        expect(existsSync(join(voiceModelDirectoryIn(root, modelId), "encoder.int8.onnx.part"))).toBe(false);
        expect(existsSync(join(voiceModelDirectoryIn(root, modelId), "encoder.int8.onnx"))).toBe(false);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core voice install polling reports progress until installed", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-voice-progress-"));
    const socketPath = join(root, "host.sock");
    const model = voiceModelStatus(root, modelId)!;
    let statusCalls = 0;
    const progress: unknown[] = [];
    const server = await startHostServer({
        socketPath,
        lockPath: join(root, "host.json"),
        home: join(root, "home"),
        handleExtensionRequest: async (_id, name) => {
            if (name === "install") return { ok: true };
            if (name === "install-status") {
                statusCalls++;
                if (statusCalls === 1) {
                    return {
                        state: "running",
                        progress: {
                            file: "encoder.int8.onnx", file_index: 0, file_count: 1,
                            bytes_done: 100, bytes_total: 1000, file_bytes_done: 100, file_bytes_total: 1000,
                        },
                    } as unknown as JsonValue;
                }
                return { state: "installed", model } as unknown as JsonValue;
            }
            throw new Error(`unexpected request ${name}`);
        },
    });
    try {
        const result = await installVoiceModelThroughHost(socketPath, modelId, {
            onProgress: (update) => progress.push(update),
        });
        expect(result.ok).toBe(true);
        expect(statusCalls).toBe(2);
        expect(progress).toEqual([{ percent: 10, bytesDone: 100, bytesTotal: 1000, file: "encoder.int8.onnx" }]);
    } finally {
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
});

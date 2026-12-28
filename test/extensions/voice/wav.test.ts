import { expect, test } from "bun:test";

import { parseWorkerResult } from "../../../extensions/voice/transcribe.ts";
import { hotwordsFromKeyterms } from "../../../extensions/voice/transcribe-worker.ts";
import { decodeWav, encodePcm16Wav, probeWav, WavFormatError } from "../../../extensions/voice/wav.ts";

test("@core voice WAV round-trips PCM16 and reports its length", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]);
    const wav = encodePcm16Wav(samples, 16_000);
    const probe = probeWav(wav);
    expect(probe.sampleRate).toBe(16_000);
    expect(probe.channels).toBe(1);
    expect(probe.frames).toBe(6);
    const decoded = decodeWav(wav);
    expect(decoded.sampleRate).toBe(16_000);
    expect(decoded.samples.length).toBe(6);
    expect(decoded.samples[1]).toBeCloseTo(0.5, 3);
    expect(decoded.samples[2]).toBeCloseTo(-0.5, 3);
});

test("@core voice WAV refuses non-WAV, truncated and non-PCM16 audio", () => {
    expect(() => decodeWav(new Uint8Array(100))).toThrow(WavFormatError);
    const good = encodePcm16Wav(new Float32Array([0.1, 0.2]), 16_000);
    expect(() => decodeWav(good.subarray(0, 30))).toThrow(WavFormatError);
    // Mark the format as IEEE float (audioFormat 3).
    const floatWav = good.slice();
    new DataView(floatWav.buffer).setUint16(20, 3, true);
    expect(() => decodeWav(floatWav)).toThrow(WavFormatError);
});

test("@core voice worker result parses around native logs", () => {
    expect(parseWorkerResult("noise\n__VERA_TRANSCRIBE_RESULT__\n{\"ok\":true,\"text\":\" hello \"}\n")).toEqual({ ok: true, text: " hello " });
    expect(parseWorkerResult("noise only")).toBeUndefined();
    expect(parseWorkerResult("__VERA_TRANSCRIBE_RESULT__\n{\"ok\":false,\"error\":\"bad\"}\n")).toEqual({ ok: false, reason: "transcription_failed", detail: "bad" });
});

test("@core voice keyterms become safe hotwords", () => {
    expect(hotwordsFromKeyterms([])).toBe("");
    expect(hotwordsFromKeyterms(undefined)).toBe("");
    expect(hotwordsFromKeyterms(["Vera", "two words", "a/b", "Vera", "  "])).toBe("Vera/two words/a b");
});

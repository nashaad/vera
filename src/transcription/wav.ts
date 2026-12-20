// Minimal PCM16 WAV reader/writer for dictation audio. The client records at
// the device rate and resamples to 16 kHz mono; the host accepts any PCM16
// rate and downmixes to mono.

export class WavFormatError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "WavFormatError";
    }
}

export interface DecodedWav {
    readonly sampleRate: number;
    readonly channels: number;
    readonly samples: Float32Array;
}

export interface WavProbe {
    readonly sampleRate: number;
    readonly channels: number;
    readonly frames: number;
    readonly dataOffset: number;
}

export function probeWav(bytes: Uint8Array): WavProbe {
    if (bytes.byteLength < 44) throw new WavFormatError("The audio is too short to be a WAV file.");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (tag(bytes, 0) !== "RIFF" || tag(bytes, 8) !== "WAVE") {
        throw new WavFormatError("The audio is not a RIFF/WAVE file.");
    }
    let fmt: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | undefined;
    let data: { offset: number; size: number } | undefined;
    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
        const id = tag(bytes, offset);
        const size = view.getUint32(offset + 4, true);
        const body = offset + 8;
        if (id === "fmt ") {
            if (size < 16 || body + 16 > bytes.byteLength) throw new WavFormatError("The WAV format chunk is damaged.");
            fmt = {
                audioFormat: view.getUint16(body, true),
                channels: view.getUint16(body + 2, true),
                sampleRate: view.getUint32(body + 4, true),
                bitsPerSample: view.getUint16(body + 14, true),
            };
        } else if (id === "data") {
            data = { offset: body, size: Math.min(size, bytes.byteLength - body) };
        }
        offset = body + size + (size % 2);
    }
    if (fmt === undefined || data === undefined) throw new WavFormatError("The WAV file has no audio data.");
    if (fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16) {
        throw new WavFormatError("Only 16-bit PCM WAV audio is accepted.");
    }
    if (fmt.channels !== 1 && fmt.channels !== 2) throw new WavFormatError("Only mono or stereo audio is accepted.");
    if (fmt.sampleRate < 8000 || fmt.sampleRate > 192000) throw new WavFormatError("The WAV sample rate is out of range.");
    const frameBytes = 2 * fmt.channels;
    const frames = Math.floor(data.size / frameBytes);
    if (frames === 0) throw new WavFormatError("The WAV file contains no samples.");
    return { sampleRate: fmt.sampleRate, channels: fmt.channels, frames, dataOffset: data.offset };
}

export function decodeWav(bytes: Uint8Array): DecodedWav {
    const probe = probeWav(bytes);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const frameBytes = 2 * probe.channels;
    const samples = new Float32Array(probe.frames);
    const scale = 1 / 32768;
    for (let frame = 0; frame < probe.frames; frame++) {
        let sum = 0;
        const base = probe.dataOffset + frame * frameBytes;
        for (let channel = 0; channel < probe.channels; channel++) {
            sum += view.getInt16(base + channel * 2, true);
        }
        samples[frame] = (sum / probe.channels) * scale;
    }
    return { sampleRate: probe.sampleRate, channels: probe.channels, samples };
}

export function wavDurationSeconds(bytes: Uint8Array): number {
    const probe = probeWav(bytes);
    return probe.frames / probe.sampleRate;
}

export function encodePcm16Wav(samples: Float32Array, sampleRate: number): Uint8Array {
    const dataBytes = samples.length * 2;
    const out = new Uint8Array(44 + dataBytes);
    const view = new DataView(out.buffer);
    writeTag(out, 0, "RIFF");
    view.setUint32(4, 36 + dataBytes, true);
    writeTag(out, 8, "WAVE");
    writeTag(out, 12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeTag(out, 36, "data");
    view.setUint32(40, dataBytes, true);
    for (let i = 0; i < samples.length; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i]!));
        view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
    }
    return out;
}

function tag(bytes: Uint8Array, offset: number): string {
    return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
}

function writeTag(bytes: Uint8Array, offset: number, value: string): void {
    for (let i = 0; i < 4; i++) bytes[offset + i] = value.charCodeAt(i);
}

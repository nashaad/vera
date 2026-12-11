import { connect, type Socket } from "node:net";

/**
 * Client for the Airlock guest exec server, spoken over the unix socket Lima
 * forwards from the VM. Frames are one type byte, a big-endian uint32 length,
 * then the payload. See go/internal/airlock/wire.go.
 */

const FRAME_REQUEST = 0x51; // Q
const FRAME_STDOUT = 0x4f; // O
const FRAME_STDERR = 0x52; // R
const FRAME_EXIT = 0x58; // X
const FRAME_ANSWER = 0x41; // A
const FRAME_FAILURE = 0x46; // F
const MAX_FRAME = 64 * 1024 * 1024;

export interface GuestFileInfo {
    readonly name: string;
    readonly path?: string;
    readonly kind: "file" | "dir" | "symlink" | "other";
    readonly size: number;
    readonly mode: number;
    readonly mtime_ms: number;
    readonly target?: string;
}

export interface GuestAnswer {
    readonly data?: string; // base64
    readonly size?: number;
    readonly truncated?: boolean;
    readonly path?: string;
    readonly info?: GuestFileInfo;
    readonly entries?: readonly GuestFileInfo[];
    readonly created?: readonly string[];
    readonly status?: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly final_url?: string;
    readonly user?: string;
    readonly uid?: number;
    readonly version?: string;
}

export interface GuestExitStatus {
    readonly exit_code: number;
    readonly signal?: string;
    readonly timed_out?: boolean;
}

/** A failure the guest reported, with an errno-style code where there is one. */
export class GuestError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
        super(message);
        this.code = code;
        this.name = "GuestError";
    }
}

export interface GuestRequest {
    readonly op: string;
    readonly command?: string;
    readonly argv?: readonly string[];
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly timeout_ms?: number;
    readonly path?: string;
    /** Bytes for a write; sent as base64 like Go's []byte. */
    readonly data?: string;
    readonly offset?: number;
    readonly max_bytes?: number;
    readonly mkdirs?: boolean;
    readonly mode?: number;
    readonly url?: string;
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
}

export interface GuestExecResult {
    readonly status: GuestExitStatus;
    readonly stdout: Buffer;
    readonly stderr: Buffer;
}

function frame(kind: number, payload: Uint8Array): Buffer {
    const header = Buffer.alloc(5);
    header[0] = kind;
    header.writeUInt32BE(payload.byteLength, 1);
    return Buffer.concat([header, payload]);
}

class FrameReader {
    private buffer: Buffer = Buffer.alloc(0);
    push(chunk: Buffer): Array<{ kind: number; payload: Buffer }> {
        this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        const frames: Array<{ kind: number; payload: Buffer }> = [];
        while (this.buffer.length >= 5) {
            const size = this.buffer.readUInt32BE(1);
            if (size > MAX_FRAME) throw new Error("Airlock frame exceeds limit");
            if (this.buffer.length < 5 + size) break;
            frames.push({ kind: this.buffer[0]!, payload: this.buffer.subarray(5, 5 + size) });
            this.buffer = this.buffer.subarray(5 + size);
        }
        return frames;
    }
}

export class GuestClient {
    constructor(readonly socketPath: string) {}

    /** Runs a non-exec request and returns its answer. */
    async call(request: GuestRequest, signal?: AbortSignal): Promise<GuestAnswer> {
        if (request.op === "exec") throw new Error("use exec() for exec");
        let answer: GuestAnswer | undefined;
        await this.converse(request, signal, (kind, payload) => {
            if (kind === FRAME_ANSWER) {
                answer = JSON.parse(payload.toString("utf8")) as GuestAnswer;
                return true;
            }
            return false;
        });
        if (answer === undefined) throw new Error("Airlock guest closed without an answer");
        return answer;
    }

    /** Runs a command as the tool user and collects its output. */
    async exec(
        request: Omit<GuestRequest, "op">,
        signal?: AbortSignal,
        onOutput?: (stream: "stdout" | "stderr", chunk: Buffer) => void,
    ): Promise<GuestExecResult> {
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let status: GuestExitStatus | undefined;
        await this.converse({ ...request, op: "exec" }, signal, (kind, payload) => {
            if (kind === FRAME_STDOUT) {
                stdout.push(Buffer.from(payload));
                onOutput?.("stdout", payload);
            } else if (kind === FRAME_STDERR) {
                stderr.push(Buffer.from(payload));
                onOutput?.("stderr", payload);
            } else if (kind === FRAME_EXIT) {
                status = JSON.parse(payload.toString("utf8")) as GuestExitStatus;
                return true;
            }
            return false;
        });
        if (status === undefined) throw new Error("Airlock guest closed without an exit status");
        return { status, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
    }

    private converse(
        request: GuestRequest,
        signal: AbortSignal | undefined,
        onFrame: (kind: number, payload: Buffer) => boolean,
    ): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            signal?.throwIfAborted();
            const socket: Socket = connect(this.socketPath);
            const reader = new FrameReader();
            let settled = false;
            const finish = (error?: Error): void => {
                if (settled) return;
                settled = true;
                signal?.removeEventListener("abort", onAbort);
                socket.destroy();
                if (error === undefined) resolve();
                else reject(error);
            };
            const onAbort = (): void => finish(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
            signal?.addEventListener("abort", onAbort, { once: true });
            socket.on("connect", () => {
                socket.write(frame(FRAME_REQUEST, Buffer.from(JSON.stringify(request), "utf8")));
            });
            socket.on("data", (chunk: Buffer) => {
                try {
                    for (const { kind, payload } of reader.push(chunk)) {
                        if (kind === FRAME_FAILURE) {
                            const failure = JSON.parse(payload.toString("utf8")) as { code?: string; message?: string };
                            finish(new GuestError(failure.code ?? "", failure.message ?? "Airlock guest failure"));
                            return;
                        }
                        if (onFrame(kind, payload)) {
                            finish();
                            return;
                        }
                    }
                } catch (error) {
                    finish(error instanceof Error ? error : new Error(String(error)));
                }
            });
            socket.on("error", (error) => finish(new Error(`Airlock VM is not reachable: ${error.message}`)));
            socket.on("close", () => finish(new Error("Airlock guest closed the connection")));
        });
    }
}

export function isGuestNotFound(error: unknown): boolean {
    return error instanceof GuestError && error.code === "ENOENT";
}

export function decodeGuestData(answer: GuestAnswer): Buffer {
    return answer.data === undefined ? Buffer.alloc(0) : Buffer.from(answer.data, "base64");
}

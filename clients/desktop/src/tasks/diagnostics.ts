import { StringDecoder } from "node:string_decoder";

import { writeTaskDiagnostic } from "./diagnostic-store.ts";

export const MAX_TASK_STDERR_BYTES = 8 * 1024;
const MAX_SERVICE_NAME_CHARS = 200;

export function logTaskDiagnostics(stderr: NodeJS.ReadableStream | null, name: string, log: (message: string) => void = writeTaskDiagnostic): (code: number) => void {
    const service = name.slice(0, MAX_SERVICE_NAME_CHARS).replace(/[\r\n]/g, " ");
    const decoder = new StringDecoder("utf8");
    let remaining = MAX_TASK_STDERR_BYTES;
    let truncated = false;
    const emit = (message: string): void => {
        try { log(message); } catch {}
    };
    const write = (text: string): void => {
        if (text.length > 0) emit(`[${service}] stderr: ${text}`);
    };
    stderr?.on("data", (chunk: Buffer) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const accepted = bytes.subarray(0, remaining);
        remaining -= accepted.length;
        write(decoder.write(accepted));
        if (bytes.length > accepted.length && !truncated) {
            truncated = true;
            emit(`[${service}] stderr truncated`);
        }
    });
    stderr?.on("end", () => write(decoder.end()));
    stderr?.on("error", () => {});
    return (code) => emit(`[${service}] exited with code ${code}`);
}

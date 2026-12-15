import { Buffer } from "node:buffer";
import {
    MAX_MODEL_DETAILS_BYTES,
    MAX_MODEL_DOCUMENT_BYTES,
    projectModelDetails,
} from "./model-details.ts";

export async function runModelDetailsWorker(): Promise<void> {
    const sources = process.argv.slice(2);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
        for await (const chunk of process.stdin) {
            const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bytes += data.byteLength;
            if (bytes > MAX_MODEL_DOCUMENT_BYTES) {
                writeFailure("model price list is too large");
                return;
            }
            chunks.push(data);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        const providers = projectModelDetails(body, sources) ?? null;
        const output = JSON.stringify({ ok: true, providers });
        if (Buffer.byteLength(output) > MAX_MODEL_DETAILS_BYTES) {
            writeFailure("model price list projection is too large");
            return;
        }
        process.stdout.write(output);
    } catch (error) {
        writeFailure(error instanceof Error ? error.message : "model price data parse failed");
    }
}

function writeFailure(error: string): void {
    process.stdout.write(JSON.stringify({ ok: false, error }));
}

if (import.meta.main) await runModelDetailsWorker();

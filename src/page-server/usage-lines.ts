import { open } from "node:fs/promises";

const CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const TYPE_SNIFF_BYTES = 64;
const LEADING_TYPE = /^\{\s*"type"\s*:\s*"([a-z_]+)"/;

const ASSISTANT = Buffer.from('"assistant"');
const COMPACTION = Buffer.from('"compaction"');
const SESSION_ASK = Buffer.from('"session_ask"');

export interface FileLine {
    /** Valid only until the next line is read: it points into a reused chunk. */
    readonly bytes: Buffer;
    /** The byte offset just past this line's newline. */
    readonly next: number;
    /** False for a last line with no newline, which a writer may still be appending. */
    readonly complete: boolean;
}

// Reads a JSONL file from `from` in fixed chunks, without decoding any line.
export async function* fileLines(path: string, from = 0): AsyncGenerator<FileLine> {
    const file = await open(path, "r");
    try {
        const chunk = Buffer.alloc(CHUNK_BYTES);
        let carry: Buffer = Buffer.alloc(0);
        let position = from;
        while (true) {
            const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
            if (bytesRead === 0) break;
            const bytesStart = position - carry.length;
            position += bytesRead;
            const bytes = carry.length === 0
                ? chunk.subarray(0, bytesRead)
                : Buffer.concat([carry, chunk.subarray(0, bytesRead)]);
            let lineStart = 0;
            let lineEnd = bytes.indexOf(NEWLINE, lineStart);
            while (lineEnd !== -1) {
                yield {
                    bytes: bytes.subarray(lineStart, lineEnd),
                    next: bytesStart + lineEnd + 1,
                    complete: true,
                };
                lineStart = lineEnd + 1;
                lineEnd = bytes.indexOf(NEWLINE, lineStart);
            }
            // Copied, because the next read overwrites the chunk this slice points into.
            carry = Buffer.from(bytes.subarray(lineStart));
        }
        if (carry.length > 0) {
            yield { bytes: carry, next: position, complete: false };
        }
    } finally {
        await file.close();
    }
}

// Yields, decoded, the session file lines that can hold a billed model call.
// Other lines are dropped from their bytes, so they are never decoded or parsed.
export async function* readUsageLines(path: string): AsyncGenerator<string> {
    for await (const line of fileLines(path)) {
        if (mayHoldUsage(line.bytes)) yield decodeLine(line.bytes);
    }
}

export function decodeLine(line: Buffer): string {
    const end = line.length > 0 && line[line.length - 1] === CARRIAGE_RETURN
        ? line.length - 1
        : line.length;
    return line.toString("utf8", 0, end);
}

function mayHoldUsage(line: Buffer): boolean {
    switch (recordType(line)) {
        case "compaction":
        case "session_ask":
            return true;
        case "message":
        case "turn_start":
            return line.includes(ASSISTANT);
        case undefined:
            return line.includes(ASSISTANT)
                || line.includes(COMPACTION)
                || line.includes(SESSION_ASK);
        default:
            return false;
    }
}

// The record's first key, when the writer put `type` first. Undefined means "look closer".
function recordType(line: Buffer): string | undefined {
    const head = line.toString("latin1", 0, Math.min(line.length, TYPE_SNIFF_BYTES));
    return LEADING_TYPE.exec(head)?.[1];
}

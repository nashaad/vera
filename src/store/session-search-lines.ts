/**
 * Reads a session file and hands a search the lines it has to parse. A line is
 * left out only when its raw bytes show it cannot hold the search token, a
 * session record or a null message.
 */
import { open } from "node:fs/promises";

// Most session files are small, so a block starts small and grows to the full size once one fills it.
const FIRST_READ_BYTES = 64 * 1_024;
const READ_BYTES = 1_024 * 1_024;
const NEWLINE = 0x0a;
const SPACE = 0x20;
const COLON = 0x3a;
const TYPE_KEY = Buffer.from('"type"');
const MESSAGE_KEY = Buffer.from('"message"');

export interface SessionLineSearch {
    readonly token: string;
    readonly maxLineChars: number;
    // True while the caller still needs every line, such as before it has found a title.
    readonly wantsEveryLine: () => boolean;
    readonly read: (line: string) => void;
}

/**
 * The longest part of the query that a JSON writer stores as it is: printable
 * ASCII without spaces, quotes or backslashes. Empty when there is none.
 */
export function searchToken(needle: string): string {
    return needle.split(/[^\x21-\x7e]|["\\]/).reduce(
        (longest, part) => part.length > longest.length ? part : longest,
        "",
    );
}

export async function readSearchLines(path: string, search: SessionLineSearch): Promise<void> {
    const file = await open(path, "r");
    try {
        // A character is at most 4 bytes here, so a longer unfinished line can never be read.
        const maxLineBytes = search.maxLineChars * 4;
        let block = new LineBlock(FIRST_READ_BYTES);
        let pending = 0;
        let tooLong = false;
        let first = true;
        for (;;) {
            if (pending === block.bytes.length) block = block.grown(pending * 2);
            const { bytesRead } = await file.read(block.bytes, pending, block.bytes.length - pending, null);
            const length = pending + bytesRead;
            // A byte order mark becomes spaces, which JSON allows before a record.
            if (first && block.bytes.toString("latin1", 0, 3) === "\xef\xbb\xbf") block.bytes.fill(" ", 0, 3);
            first = false;
            let start = 0;
            if (tooLong) {
                const newline = block.bytes.subarray(0, length).indexOf(NEWLINE);
                start = newline === -1 ? length : newline + 1;
                tooLong = newline === -1;
            }
            const lastNewline = bytesRead === 0 ? length : block.bytes.lastIndexOf(NEWLINE, length - 1);
            const end = lastNewline < start ? start : Math.min(lastNewline + 1, length);
            if (end > start) readBlock(block, start, end, search);
            if (bytesRead === 0) return;
            pending = length - end;
            const filled = length === block.bytes.length;
            block.bytes.copyWithin(0, end, length);
            if (pending > maxLineBytes) {
                pending = 0;
                tooLong = true;
            }
            if (filled && block.bytes.length < READ_BYTES) block = block.grown(READ_BYTES);
        }
    } finally {
        await file.close();
    }
}

// The bytes read from a file, with room for a lower-cased copy of them.
class LineBlock {
    readonly bytes: Buffer;
    private readonly lowered: Buffer;

    constructor(size: number) {
        this.bytes = Buffer.from(new ArrayBuffer(size));
        this.lowered = Buffer.from(new ArrayBuffer(size));
    }

    grown(size: number): LineBlock {
        const next = new LineBlock(Math.ceil(size / 4) * 4);
        this.bytes.copy(next.bytes);
        return next;
    }

    // Sets the lower-case bit on every byte, four at a time. Other bytes change too,
    // which only adds lines to parse, as long as the text searched for is folded the same way.
    lowerCased(end: number): Buffer {
        const words = Math.ceil(end / 4);
        const from = new Uint32Array(this.bytes.buffer, 0, words);
        const to = new Uint32Array(this.lowered.buffer, 0, words);
        for (let index = 0; index < words; index++) to[index] = from[index]! | 0x20202020;
        return this.lowered.subarray(0, end);
    }
}

function readBlock(block: LineBlock, start: number, end: number, search: SessionLineSearch): void {
    let at = start;
    while (at < end && (search.token === "" || search.wantsEveryLine())) {
        at = readLine(block.bytes, at, end, search);
    }
    if (at >= end) return;
    let next = at;
    for (const position of candidatePositions(block, at, end, search.token)) {
        if (position < next) continue;
        next = readLine(block.bytes, block.bytes.lastIndexOf(NEWLINE, position) + 1, end, search);
    }
}

// Reads the line that starts at `start` and returns where the next one starts.
function readLine(bytes: Buffer, start: number, end: number, search: SessionLineSearch): number {
    const newline = bytes.indexOf(NEWLINE, start);
    const stop = newline === -1 || newline >= end ? end : newline;
    if (stop - start <= search.maxLineChars * 4) {
        search.read(bytes.toString("utf8", start, stop));
    }
    return stop + 1;
}

// Every place in the block that means the line around it has to be parsed, in file order.
function candidatePositions(block: LineBlock, start: number, end: number, token: string): number[] {
    const lowered = block.lowerCased(end);
    const positions: number[] = [];
    const find = (text: string, matters: (position: number) => boolean = () => true): void => {
        const wanted = Buffer.from(text).map((byte) => byte | 0x20);
        let at = lowered.indexOf(wanted, start);
        while (at !== -1) {
            if (matters(at)) {
                positions.push(at);
                // One match is enough for a line, so the next search starts after it.
                at = block.bytes.indexOf(NEWLINE, at);
                if (at === -1 || at >= end) return;
            }
            at = lowered.indexOf(wanted, at + 1);
        }
    };
    find(token);
    // Session and session_name records.
    find('"session', (at) => isValueOf(block.bytes, at, TYPE_KEY));
    // A null message has to reach the reader, which fails on it.
    find("null", (at) => isValueOf(block.bytes, at, MESSAGE_KEY));
    find("\\u", (at) => escapeMatters(block.bytes, at));
    // The other ways decoded text can hold the token without the bytes holding it:
    // an escaped slash, and the two characters that lower-case into ASCII.
    if (token.includes("/")) find("\\/");
    if (token.includes("i")) find("\u0130");
    if (token.includes("k")) find("\u212a");
    return positions.sort((left, right) => left - right);
}

// Whether the value that starts at `at` belongs to `key`.
function isValueOf(bytes: Buffer, at: number, key: Buffer): boolean {
    let before = at - 1;
    while (bytes[before] === SPACE) before--;
    if (bytes[before] !== COLON) return false;
    before--;
    while (bytes[before] === SPACE) before--;
    const start = before - key.length + 1;
    return start >= 0 && key.compare(bytes, start, before + 1) === 0;
}

// A \u escape can hide the token only when it stands for ASCII text or one of those two characters.
function escapeMatters(bytes: Buffer, at: number): boolean {
    if (bytes[at] !== 0x5c || bytes[at + 1] !== 0x75) return false;
    const code = Number.parseInt(bytes.toString("latin1", at + 2, at + 6), 16);
    return (code >= 0x20 && code <= 0x7e) || code === 0x130 || code === 0x212a;
}

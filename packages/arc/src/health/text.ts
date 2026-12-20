const controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

export function byteLength(text: string): number {
    return Buffer.byteLength(text, "utf8");
}

export function stripControl(text: string): string {
    return text.replace(controlCharacters, "");
}

// One line of text that is safe to place inside a fenced block.
export function oneLine(text: string, maxCharacters: number): string {
    const flat = stripControl(text).replace(/\s+/g, " ").trim();
    return flat.length > maxCharacters ? `${flat.slice(0, maxCharacters - 1)}…` : flat;
}

// A fence longer than any run of backticks in the text, so the text cannot close it.
export function fenceFor(text: string): string {
    let longest = 0;
    for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
    return "`".repeat(Math.max(3, longest + 1));
}

export function fenced(label: string, body: string): string {
    const fence = fenceFor(body);
    return `${label}\n${fence}text\n${body}\n${fence}`;
}

function sliceBytes(text: string, maxBytes: number): string {
    const bytes = Buffer.from(text, "utf8");
    if (bytes.length <= maxBytes) return text;
    return new TextDecoder("utf-8").decode(bytes.subarray(0, Math.max(0, maxBytes))).replace(/\uFFFD+$/, "");
}

export interface Cut {
    text: string;
    shortened: boolean;
}

// Keeps whole text that fits. Otherwise cuts at a paragraph, line, sentence or word end and adds a visible marker.
export function cutAtBoundary(text: string, maxBytes: number): Cut {
    const total = byteLength(text);
    if (total <= maxBytes) return { text, shortened: false };
    const marker = `\n[shortened: first ${maxBytes} of ${total} bytes shown]`;
    const room = Math.max(0, maxBytes - byteLength(marker));
    const head = sliceBytes(text, room);
    return { text: `${boundaryTrim(head)}${marker}`, shortened: true };
}

function boundaryTrim(head: string): string {
    const floor = head.length / 2;
    for (const mark of ["\n\n", "\n", ". ", " "]) {
        const at = head.lastIndexOf(mark);
        if (at > floor) return head.slice(0, at + (mark === ". " ? 1 : 0)).trimEnd();
    }
    return head.trimEnd();
}

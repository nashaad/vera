import type { ProjectContextTurn } from "../../store/session-branch.ts";

export const PROJECT_CONTEXT_MESSAGE_BYTES = 8192;
export const PROJECT_CONTEXT_KEEP_BYTES = 4096;
export const PROJECT_CONTEXT_TITLE_CHARACTERS = 80;
export const PROJECT_CONTEXT_WINDOW_BYTES = 32 * 1024;
export const PROJECT_CONTEXT_DELTA_ALLOWANCE_BYTES = 4 * 1024;
export const PROJECT_CONTEXT_DELTA_BYTES = PROJECT_CONTEXT_WINDOW_BYTES + PROJECT_CONTEXT_DELTA_ALLOWANCE_BYTES;
// A delta message carries its role, internal flag and text part before the text.
export const PROJECT_CONTEXT_DELTA_MESSAGE_BYTES = 64;
export const PROJECT_CONTEXT_DELTA_MESSAGES = Math.floor(PROJECT_CONTEXT_DELTA_BYTES / PROJECT_CONTEXT_DELTA_MESSAGE_BYTES);

const CUT_NOTE = /\[Cut \d+ bytes from the middle\. The full message is in thread "[^"\n]*"\.\]/;

export function projectContextTitle(title: string | undefined, fallbackId: string): string {
    const cleaned = (title ?? "").trim().replace(/\s+/g, " ").replace(/"/g, "'");
    if (cleaned.length === 0) return fallbackId;
    return Array.from(cleaned).slice(0, PROJECT_CONTEXT_TITLE_CHARACTERS).join("");
}

export function projectContextPersonHeader(title: string): string {
    return `Person in thread "${title}":`;
}

export function projectContextReplyHeader(title: string): string {
    return `Thread "${title}" replied:`;
}

export function projectContextCutNote(removed: number, title: string): string {
    return `[Cut ${removed} bytes from the middle. The full message is in thread "${title}".]`;
}

export function projectContextTurnText(title: string, turn: ProjectContextTurn): string {
    const blocks: string[] = [];
    if (turn.person !== null) {
        blocks.push(`${projectContextPersonHeader(title)}\n${capProjectContextText(turn.person, title)}`);
    }
    if (turn.reply !== null) {
        blocks.push(`${projectContextReplyHeader(title)}\n${capProjectContextText(turn.reply, title)}`);
    }
    return blocks.join("\n\n");
}

export function projectContextReportText(title: string, status: string, summary: string): string {
    return `Thread "${title}" reported ${status}:\n${summary}`;
}

export function projectContextSoftLine(turns: number, title: string, reports = 0): string {
    if (reports > 0) {
        const caught = `${reports} new ${reports === 1 ? "report" : "reports"}`;
        return turns === 0
            ? `Caught up with ${caught} from thread "${title}".`
            : `Caught up with ${turns} new ${turns === 1 ? "turn" : "turns"} and ${caught} from thread "${title}".`;
    }
    return `Caught up with ${turns} new ${turns === 1 ? "turn" : "turns"} from thread "${title}".`;
}

export function projectContextBlockLimit(title: string): number {
    const cut = Buffer.byteLength(projectContextCutNote(Number.MAX_SAFE_INTEGER, title), "utf8") + 4;
    return PROJECT_CONTEXT_MESSAGE_BYTES + cut;
}

export function projectContextMessageLimit(title: string): number {
    const block = projectContextBlockLimit(title);
    const person = Buffer.byteLength(projectContextPersonHeader(title), "utf8") + 1;
    const reply = Buffer.byteLength(projectContextReplyHeader(title), "utf8") + 1;
    return person + reply + 2 * block + 2;
}

export function projectContextMessageFits(text: string, title: string): boolean {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > projectContextMessageLimit(title)) return false;
    if (bytes <= PROJECT_CONTEXT_MESSAGE_BYTES) return true;

    const personHeader = `${projectContextPersonHeader(title)}\n`;
    const replyHeader = `${projectContextReplyHeader(title)}\n`;
    if (text.startsWith(personHeader)) {
        const body = text.slice(personHeader.length);
        if (projectContextBlockFits(body, title)) return true;
        const marker = `\n\n${projectContextReplyHeader(title)}\n`;
        let from = 0;
        while (from < body.length) {
            const split = body.indexOf(marker, from);
            if (split < 0) break;
            if (projectContextBlockFits(body.slice(0, split), title)
                && projectContextBlockFits(body.slice(split + marker.length), title)) return true;
            from = split + 1;
        }
        return false;
    }
    if (text.startsWith(replyHeader)) {
        return projectContextBlockFits(text.slice(replyHeader.length), title);
    }
    return false;
}

function projectContextBlockFits(text: string, title: string): boolean {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes <= PROJECT_CONTEXT_MESSAGE_BYTES) return true;
    return bytes <= projectContextBlockLimit(title) && CUT_NOTE.test(text);
}

export function capProjectContextText(text: string, title: string): string {
    const bytes = Buffer.from(text, "utf8");
    if (bytes.byteLength <= PROJECT_CONTEXT_MESSAGE_BYTES) return text;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let prefixEnd = PROJECT_CONTEXT_KEEP_BYTES;
    let prefix = "";
    while (prefixEnd > 0) {
        try {
            prefix = decoder.decode(bytes.subarray(0, prefixEnd));
            break;
        } catch {
            prefixEnd -= 1;
        }
    }
    let suffixStart = bytes.byteLength - PROJECT_CONTEXT_KEEP_BYTES;
    let suffix = "";
    while (suffixStart < bytes.byteLength) {
        try {
            suffix = decoder.decode(bytes.subarray(suffixStart));
            break;
        } catch {
            suffixStart += 1;
        }
    }
    const removed = bytes.byteLength - prefixEnd - (bytes.byteLength - suffixStart);
    return `${prefix}\n\n${projectContextCutNote(removed, title)}\n\n${suffix}`;
}

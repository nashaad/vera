import type { ProjectContextTurn } from "../../store/session-branch.ts";

export const PROJECT_CONTEXT_MESSAGE_BYTES = 8192;
export const PROJECT_CONTEXT_KEEP_BYTES = 4096;
export const PROJECT_CONTEXT_TITLE_CHARACTERS = 80;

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

export function projectContextSoftLine(turns: number, title: string): string {
    return `Caught up with ${turns} new ${turns === 1 ? "turn" : "turns"} from thread "${title}".`;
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

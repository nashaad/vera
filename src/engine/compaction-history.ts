import type { ModelMessage, TextContent, UserMessage } from "../model/types.ts";
import { COMPACTED_HISTORY_FIRST_SENTENCE } from "./compaction.ts";
import { realToolCall } from "../tools/on-demand.ts";

const HISTORY_INTRO = `${COMPACTED_HISTORY_FIRST_SENTENCE} The excerpts below preserve earlier user messages, your closing replies, and exchanges where the user answered a question. They appear in time order. Markers show where text or entire messages were omitted. The summary follows the excerpts, then the most recent turns. The session log is at {{PATH}}.

Use these exchanges to recover the user's intent and the state of the work. A completed request stays complete. Carry each instruction forward within the scope the user gave it, accounting for later corrections. A past approval applies only to the action the user authorized. If a reply describes an action and its outcome matters for the next step, search the log or check the current state before repeating it.`;

interface Copy {
    readonly kind: "user" | "assistant" | "exchange";
    readonly text: string;
    readonly cut: boolean;
    readonly previous: boolean;
    readonly messageIndex?: number;
    readonly resultIndex?: number;
    readonly callId?: string;
    kept: boolean;
}

interface Gap {
    readonly kind: "gap";
    count: number;
}

type Item = Copy | Gap;

export interface HistorySelection {
    readonly message?: UserMessage;
    readonly marks: ReadonlyMap<number, "kept" | "cut" | "dropped">;
    readonly callMarks: ReadonlyMap<string, "kept" | "cut" | "dropped">;
    readonly previousDropped: readonly string[];
}

function textBlocks(message: ModelMessage): string {
    return message.content.flatMap((block) =>
        block.type === "text" ? [block.text] : []
    ).join("\n");
}

function cut(text: string): { text: string; cut: boolean } {
    if (text.length <= 8_000) return { text, cut: false };
    return {
        text: `${text.slice(0, 3_000)}\n[${text.length - 8_000} characters omitted here. The full message is in the session log.]\n${text.slice(-5_000)}`,
        cut: true,
    };
}

function priorItems(message: UserMessage | undefined): Item[] {
    if (message === undefined) return [];
    const items: Item[] = [];
    for (const block of message.content.slice(1)) {
        if (block.type !== "text") continue;
        const match = /^\[(\d+) earlier messages omitted here\.\]$/.exec(block.text);
        if (match !== null) {
            items.push({ kind: "gap", count: Number(match[1]) });
            continue;
        }
        const kind = block.text.startsWith("User:\n") ? "user"
            : block.text.startsWith("You:\n") ? "assistant"
            : block.text.startsWith("You asked:\n") ? "exchange"
            : undefined;
        if (kind !== undefined) items.push({ kind, text: block.text, cut: false, previous: true, kept: true });
    }
    return items;
}

function questionAnswer(call: Readonly<Record<string, unknown>>, result: ModelMessage): string | undefined {
    if (result.role !== "tool_result" || result.isError || typeof call.question !== "string") return undefined;
    const raw = textBlocks(result);
    let answer: unknown;
    try { answer = JSON.parse(raw); } catch { return undefined; }
    if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return undefined;
    const value = answer as Record<string, unknown>;
    if (value.cancelled === true) return undefined;
    const response = value.custom === true && typeof value.text === "string"
        ? value.text
        : typeof value.label === "string"
            ? [value.label, ...(typeof value.notes === "string" ? [value.notes] : [])].join("\n")
            : undefined;
    if (response === undefined) return undefined;
    const choices = Array.isArray(call.choices) ? call.choices.flatMap((choice: unknown) => {
        if (typeof choice !== "object" || choice === null || Array.isArray(choice)) return [];
        const record = choice as Record<string, unknown>;
        return [record.label, record.description, record.preview].filter((part): part is string => typeof part === "string");
    }) : [];
    return `You asked:\n${[call.question, ...choices].join("\n")}\nThe user answered:\n${response}`;
}

export function historyIntroMessage(sessionLogPath: string | undefined): UserMessage {
    const intro = sessionLogPath === undefined
        ? HISTORY_INTRO.replace(" The session log is at {{PATH}}.", "")
        : HISTORY_INTRO.replace("{{PATH}}", () => sessionLogPath);
    return { role: "user", internal: true, content: [{ type: "text", text: intro }] };
}

export function selectHistory(
    messages: readonly ModelMessage[],
    previous: UserMessage | undefined,
    targetTokens: number,
    sessionLogPath: string | undefined,
    carriedMessageIndex: number | undefined,
    protectFirst: boolean,
    maxCopyCharacters = Infinity,
): HistorySelection {
    const items = priorItems(previous);
    messages.forEach((message, index) => {
        if (message.role === "user") {
            if (index === carriedMessageIndex || message.internal === true || message.contextSource !== undefined || message.compactionBarrier === true) return;
            const text = textBlocks(message);
            if (text.length === 0) return;
            const value = cut(text);
            items.push({ kind: "user", text: `User:\n${value.text}`, cut: value.cut, previous: false, messageIndex: index, kept: true });
        } else if (message.role === "assistant") {
            if (message.stopReason === "stop") {
                const text = textBlocks(message);
                if (text.length > 0) {
                    const value = cut(text);
                    items.push({ kind: "assistant", text: `You:\n${value.text}`, cut: value.cut, previous: false, messageIndex: index, kept: true });
                }
            }
            for (const written of message.content) {
                if (written.type !== "tool_call") continue;
                const block = realToolCall(written);
                if (block.name !== "ask_user") continue;
                const resultIndex = nextResultIndex(messages, index, block.id);
                if (resultIndex === -1) continue;
                const exchange = questionAnswer(block.input, messages[resultIndex]!);
                if (exchange === undefined) continue;
                const value = cut(exchange);
                items.push({ kind: "exchange", text: value.text, cut: value.cut, previous: false, resultIndex, callId: block.id, kept: true });
            }
        }
    });

    const firstUserIndex = items.findIndex((item) => item.kind === "user" || item.kind === "gap");
    const candidate = items[firstUserIndex];
    const first = protectFirst && candidate?.kind === "user" ? candidate : undefined;
    const budget = Math.max(0, Math.min(Math.floor(Math.min(20_000, targetTokens / 4)) * 4, maxCopyCharacters));
    let total = items.reduce((sum, item) => sum + (item.kind === "gap" ? marker(item.count).length : item.text.length), 0);
    const prev = items.map((_, index) => index - 1);
    const next = items.map((_, index) => index + 1 < items.length ? index + 1 : -1);
    const counts = items.map((item) => item.kind === "gap" ? item.count : 0);
    const remove = (index: number): void => {
        const item = items[index];
        if (item === undefined || item.kind === "gap" || !item.kept) return;
        item.kept = false;
        total -= item.text.length;
        let count = 1;
        const left = prev[index] ?? -1;
        const right = next[index] ?? -1;
        if (left >= 0 && (counts[left] ?? 0) > 0) {
            count += counts[left] ?? 0;
            total -= marker(counts[left] ?? 0).length;
            const before = prev[left] ?? -1;
            prev[index] = before;
            if (before >= 0) next[before] = index;
        }
        if (right >= 0 && (counts[right] ?? 0) > 0) {
            count += counts[right] ?? 0;
            total -= marker(counts[right] ?? 0).length;
            const after = next[right] ?? -1;
            next[index] = after;
            if (after >= 0) prev[after] = index;
        }
        counts[index] = count;
        total += marker(count).length;
    };
    for (let index = 0; index < items.length && total > budget; index += 1) {
        if (items[index]?.kind === "assistant") remove(index);
    }
    for (let index = 0; index < items.length && total > budget; index += 1) {
        const item = items[index];
        if (item === undefined || item.kind === "gap" || item.kind === "assistant" || item === first) continue;
        remove(index);
    }
    if (total > budget && first !== undefined) remove(items.indexOf(first));

    const marks = new Map<number, "kept" | "cut" | "dropped">();
    const callMarks = new Map<string, "kept" | "cut" | "dropped">();
    const previousDropped: string[] = [];
    for (const item of items) {
        if (item.kind === "gap") continue;
        const mark = !item.kept ? "dropped" : item.cut ? "cut" : "kept";
        if (item.previous && !item.kept) previousDropped.push(item.text);
        if (item.messageIndex !== undefined) marks.set(item.messageIndex, mark);
        if (item.resultIndex !== undefined) marks.set(item.resultIndex, mark);
        if (item.callId !== undefined) callMarks.set(item.callId, mark);
    }
    const blocks: TextContent[] = [];
    let gap = 0;
    for (const item of items) {
        if (item.kind === "gap") gap += item.count;
        else if (!item.kept) gap += 1;
        else {
            if (gap > 0) blocks.push({ type: "text", text: marker(gap) });
            gap = 0;
            blocks.push({ type: "text", text: item.text });
        }
    }
    if (gap > 0) blocks.push({ type: "text", text: marker(gap) });
    if (!items.some((item) => item.kind !== "gap" && item.kept)) return { marks, callMarks, previousDropped };
    const intro = historyIntroMessage(sessionLogPath);
    return {
        message: { ...intro, content: [...intro.content, ...blocks] },
        marks,
        callMarks,
        previousDropped,
    };
}

function marker(count: number): string {
    return `[${count} earlier messages omitted here.]`;
}

function nextResultIndex(messages: readonly ModelMessage[], callIndex: number, callId: string): number {
    for (let index = callIndex + 1; index < messages.length; index += 1) {
        const message = messages[index]!;
        if (message.role === "tool_result" && message.toolCallId === callId) return index;
    }
    return -1;
}

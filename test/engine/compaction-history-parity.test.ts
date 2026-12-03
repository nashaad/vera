import { expect, test } from "bun:test";
import { selectHistory } from "../../src/engine/compaction-history.ts";
import { emptyUsage, type ModelMessage } from "../../src/model/types.ts";

interface ReferenceCopy {
    readonly kind: "user" | "assistant" | "exchange";
    readonly text: string;
    readonly messageIndex: number;
    readonly resultIndex?: number;
    readonly callId?: string;
    kept: boolean;
}

function referenceBlocks(copies: readonly ReferenceCopy[]): string[] {
    if (!copies.some((copy) => copy.kept)) return [];
    const blocks: string[] = [];
    let omitted = 0;
    for (const copy of copies) {
        if (!copy.kept) {
            omitted += 1;
        } else {
            if (omitted > 0) blocks.push(`[${omitted} earlier messages omitted here.]`);
            omitted = 0;
            blocks.push(copy.text);
        }
    }
    if (omitted > 0) blocks.push(`[${omitted} earlier messages omitted here.]`);
    return blocks;
}

function referenceSelect(copies: ReferenceCopy[], budget: number): string[] {
    const first = copies.find((copy) => copy.kind === "user");
    while (referenceBlocks(copies).reduce((sum, block) => sum + block.length, 0) > budget) {
        const next = copies.find((copy) => copy.kept && copy.kind === "assistant")
            ?? copies.find((copy) => copy.kept && copy !== first)
            ?? (first?.kept === true ? first : undefined);
        if (next === undefined) break;
        next.kept = false;
    }
    return referenceBlocks(copies);
}

function textBlocks(message: ModelMessage | undefined): string[] {
    return message?.content.flatMap((block) => block.type === "text" ? [block.text] : []) ?? [];
}

test("history selection matches the direct reference across generated histories", () => {
    let seed = 0x49c12;
    const random = (max: number): number => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed % max;
    };
    for (let trial = 0; trial < 200; trial += 1) {
        const messages: ModelMessage[] = [];
        const copies: ReferenceCopy[] = [];
        const length = 2 + random(20);
        for (let index = 0; index < length; index += 1) {
            const kind = index === 0 ? 0 : random(3);
            const text = `${index}:${"x".repeat(1 + random(45))}`;
            const messageIndex = messages.length;
            if (kind === 0) {
                messages.push({ role: "user", content: [{ type: "text", text }] });
                copies.push({ kind: "user", text: `User:\n${text}`, messageIndex, kept: true });
            } else if (kind === 1) {
                messages.push({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop",
                    source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage() });
                copies.push({ kind: "assistant", text: `You:\n${text}`, messageIndex, kept: true });
            } else {
                const callId = `q-${index}`;
                const answer = `answer-${index}`;
                messages.push({ role: "assistant", stopReason: "tool_use", source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(),
                    content: [{ type: "tool_call", id: callId, name: "ask_user", input: { question: text } }] });
                const resultIndex = messages.length;
                messages.push({ role: "tool_result", toolCallId: callId, toolName: "ask_user", isError: false,
                    content: [{ type: "text", text: JSON.stringify({ custom: true, text: answer }) }] });
                copies.push({ kind: "exchange", text: `You asked:\n${text}\nThe user answered:\n${answer}`, messageIndex, resultIndex, callId, kept: true });
            }
        }
        const target = 40 + random(400);
        const maxCharacters = random(400);
        const budget = Math.min(Math.floor(Math.min(20_000, target / 4)) * 4, maxCharacters);
        const expected = referenceSelect(copies, budget);
        const actual = selectHistory(messages, undefined, target, undefined, undefined, true, maxCharacters);
        expect(textBlocks(actual.message).slice(1)).toEqual(expected);
        for (const copy of copies) {
            const mark = copy.kept ? "kept" : "dropped";
            if (copy.kind === "exchange") {
                expect(actual.callMarks.get(copy.callId!)).toBe(mark);
                expect(actual.marks.get(copy.resultIndex!)).toBe(mark);
            } else {
                expect(actual.marks.get(copy.messageIndex)).toBe(mark);
            }
        }
    }
});

import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../../src/attachments/file-limits.ts";
import type { Block } from "./model.ts";

const encoder = new TextEncoder();

function bytes(text: string): number {
    return encoder.encode(text).length;
}

export function hasConversationPaneMessages(history: readonly Block[], live: readonly Block[]): boolean {
    return [history, live].some((blocks) => blocks.some((block) => (block.kind === "user" || block.kind === "text") && block.text !== ""));
}

export function conversationPaneSnapshot(title: string, history: readonly Block[], live: readonly Block[]) {
    if (title.length > CONTEXT_ITEM_SIZE_LIMIT) throw new Error("This conversation title is too large to attach as context.");
    const selected: string[] = [];
    let textBytes = 0;
    for (const blocks of [live, history]) {
        for (let index = blocks.length - 1; index >= 0; index--) {
            const block = blocks[index];
            if (block === undefined || (block.kind !== "user" && block.kind !== "text") || block.text === "") continue;
            if (block.text.length > CONTEXT_ITEM_SIZE_LIMIT) {
                if (selected.length === 0) throw new Error("The most recent message is too large to attach as context.");
                return { kind: "text" as const, label: `last ${selected.length} loaded ${selected.length === 1 ? "message" : "messages"} of ${title}`, text: selected.reverse().join("\n\n") };
            }
            const message = `${block.kind === "user" ? "User" : "Assistant"}:\n${block.text}`;
            const nextCount = selected.length + 1;
            const label = `last ${nextCount} loaded ${nextCount === 1 ? "message" : "messages"} of ${title}`;
            const nextBytes = textBytes + bytes(message) + (selected.length === 0 ? 0 : 2);
            if (nextBytes + bytes(label) > CONTEXT_ITEM_SIZE_LIMIT) {
                if (selected.length === 0) throw new Error("The most recent message is too large to attach as context.");
                return { kind: "text" as const, label: `last ${selected.length} loaded ${selected.length === 1 ? "message" : "messages"} of ${title}`, text: selected.reverse().join("\n\n") };
            }
            selected.push(message);
            textBytes = nextBytes;
        }
    }
    if (selected.length === 0) return undefined;
    return { kind: "text" as const, label: `last ${selected.length} loaded ${selected.length === 1 ? "message" : "messages"} of ${title}`, text: selected.reverse().join("\n\n") };
}

export function subagentsPaneSnapshot(lines: Iterable<string>) {
    const label = "shown subagents";
    const selected: string[] = [];
    let size = bytes(label);
    for (const line of lines) {
        if (line.length > CONTEXT_ITEM_SIZE_LIMIT) throw new Error("The shown subagents list is too large to attach as context.");
        size += bytes(line) + (selected.length === 0 ? 0 : 1);
        if (size > CONTEXT_ITEM_SIZE_LIMIT) throw new Error("The shown subagents list is too large to attach as context.");
        selected.push(line);
    }
    if (selected.length === 0) return undefined;
    return { kind: "text" as const, label, text: selected.join("\n") };
}

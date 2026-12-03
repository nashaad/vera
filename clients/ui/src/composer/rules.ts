import { folderName } from "../protocol/sessionGroups.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import type { SessionMoveReason } from "../protocol/sessionMove.ts";

export const FOLDER_MENU_LIMIT = 8;
export const TITLE_LIMIT = 60;
export const FOLDER_MISSING_TITLE = "Folder missing";

export function folderMissingNotice(folder: string): string {
    return `The folder ${folder} no longer exists.`;
}

export const MOVE_TO_FOLDER_LABEL = "Move to folder…";

const MOVE_REFUSALS: Readonly<Record<SessionMoveReason, string>> = {
    collision: "Some of this chat's files have the same names as files in that folder.",
    busy: "Vera is still working in this conversation. Try again when it finishes.",
    invalid: "That folder can't be used.",
    not_found: "This conversation no longer exists.",
    failed: "The conversation could not be moved.",
};

export function moveRefusalNotice(reason: SessionMoveReason): string {
    return MOVE_REFUSALS[reason];
}

export interface FolderChoice {
    readonly folder: string;
    readonly name: string;
}

// Distinct folders ordered by their most recent session, newest first. Chats have no outside
// folder to offer. With `existing` given, a folder not in it is skipped.
export function folderChoices(
    rows: readonly SessionRow[],
    limit: number = FOLDER_MENU_LIMIT,
    existing?: ReadonlySet<string>,
): readonly FolderChoice[] {
    const latest = new Map<string, number>();
    for (const row of rows) {
        if (row.chat || row.workspace.length === 0) continue;
        if (existing !== undefined && !existing.has(row.workspace)) continue;
        const at = row.updatedAt ?? 0;
        const seen = latest.get(row.workspace);
        if (seen === undefined || at > seen) latest.set(row.workspace, at);
    }
    return [...latest.entries()]
        .sort((left, right) => right[1] - left[1])
        .slice(0, limit)
        .map(([folder]) => ({ folder, name: folderName(folder) }));
}

// The first non-empty line, cut to a number of code points (not UTF-16 units).
export function sessionTitle(text: string, limit: number = TITLE_LIMIT): string {
    const line = text
        .split("\n")
        .map((part) => part.trim())
        .find((part) => part.length > 0) ?? "";
    return Array.from(line).slice(0, limit).join("");
}

export interface EnterContext {
    readonly shift: boolean;
    readonly composing: boolean;
    readonly empty: boolean;
    readonly running: boolean;
    readonly queued: boolean;
}

// "passthrough" leaves the key to the textarea; "none" swallows it so no newline appears.
export type EnterAction = "passthrough" | "none" | "send" | "release-all" | "abort";

export function enterAction(context: EnterContext): EnterAction {
    if (context.composing || context.shift) return "passthrough";
    if (!context.empty) return "send";
    if (!context.running) return "none";
    return context.queued ? "release-all" : "abort";
}

export interface EscapeContext {
    readonly composing: boolean;
    readonly empty: boolean;
    readonly queued: boolean;
}

export type EscapeAction = "passthrough" | "release-one";

export function escapeAction(context: EscapeContext): EscapeAction {
    if (context.composing || !context.empty || !context.queued) return "passthrough";
    return "release-one";
}

export interface ArrowUpContext {
    readonly composing: boolean;
    readonly empty: boolean;
    readonly held: boolean;
}

export type ArrowUpAction = "passthrough" | "withdraw";

// Up in an empty box takes the newest held prompt back out of the queue to edit it.
export function arrowUpAction(context: ArrowUpContext): ArrowUpAction {
    if (context.composing || !context.empty || !context.held) return "passthrough";
    return "withdraw";
}

export interface PromptRecall {
    readonly prompts: readonly string[];
    readonly identities?: readonly symbol[];
    readonly index: number;
    readonly draft: string;
}

export interface PromptRecallContext {
    readonly key: "ArrowUp" | "ArrowDown";
    readonly text: string;
    readonly empty: boolean;
    readonly held: boolean;
    readonly composing: boolean;
    readonly modified: boolean;
    readonly popup: boolean;
    readonly selectionStart: number;
    readonly selectionEnd: number;
    readonly prompts: readonly string[];
    readonly identities?: readonly symbol[];
    readonly recall?: PromptRecall;
}

interface RecallReplacement {
    readonly kind: "replace";
    readonly text: string;
    readonly recall?: PromptRecall;
}

interface RecallPassthrough {
    readonly kind: "passthrough";
}

interface RecallWithdrawal {
    readonly kind: "withdraw";
}

export type PromptRecallAction = RecallPassthrough | RecallWithdrawal | RecallReplacement;

export function promptRecallAction(context: PromptRecallContext): PromptRecallAction {
    const { key, text, empty, held, composing, modified, popup, selectionStart, selectionEnd, prompts, identities, recall } = context;
    if (composing || modified || popup || selectionStart !== selectionEnd) return { kind: "passthrough" };
    if (key === "ArrowUp" && arrowUpAction({ composing, empty, held }) === "withdraw") return { kind: "withdraw" };
    if (recall === undefined) {
        if (key !== "ArrowUp" || !empty || prompts.length === 0) return { kind: "passthrough" };
        const index = prompts.length - 1;
        return { kind: "replace", text: prompts[index]!, recall: { prompts, ...(identities === undefined ? {} : { identities }), index, draft: text } };
    }
    if (text !== recall.prompts[recall.index]) return { kind: "passthrough" };
    let current = recall;
    if (recall.identities !== undefined && identities !== undefined) {
        const identity = recall.identities[recall.index];
        const index = identity === undefined ? -1 : identities.indexOf(identity);
        if (index === -1) return { kind: "passthrough" };
        current = { ...recall, prompts, identities, index };
    }
    if (key === "ArrowUp") {
        if (text.slice(0, selectionStart).includes("\n")) return { kind: "passthrough" };
        const index = Math.max(0, current.index - 1);
        return { kind: "replace", text: current.prompts[index]!, recall: { ...current, index } };
    }
    if (text.slice(selectionEnd).includes("\n")) return { kind: "passthrough" };
    const index = current.index + 1;
    if (index >= current.prompts.length) return { kind: "replace", text: current.draft };
    return { kind: "replace", text: current.prompts[index]!, recall: { ...current, index } };
}

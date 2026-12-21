import { isFullSessionId } from "./session-id.ts";

export type OpenTargetKind = "task" | "note" | "chat";

export interface OpenTarget {
    readonly kind: OpenTargetKind;
    readonly id: string;
}

const LINK_START = "vera://";
const MAX_TEXT_LENGTH = 128;

const ID_FORMS: Readonly<Record<OpenTargetKind, (id: string) => boolean>> = {
    task: (id) => /^[a-z][a-z0-9]{0,15}-[1-9][0-9]{0,8}$/.test(id),
    note: (id) => /^note_[0-9A-HJKMNP-TV-Z]{26}$/.test(id),
    chat: isFullSessionId,
};

// Reads `vera://task/mbp-324`, `task:mbp-324` or the bare id `mbp-324`.
export function readOpenTarget(text: string): OpenTarget | undefined {
    if (text.length > MAX_TEXT_LENGTH) return undefined;
    if (text.startsWith(LINK_START)) return readNamed(text.slice(LINK_START.length).replace(/\/$/, ""), "/");
    if (text.includes(":")) return readNamed(text, ":");
    const kind = (["task", "note", "chat"] as const).find((candidate) => ID_FORMS[candidate](text));
    return kind === undefined ? undefined : { kind, id: text };
}

export function openLink(target: OpenTarget): string {
    return `${LINK_START}${target.kind}/${target.id}`;
}

export function isOpenTarget(value: unknown): value is OpenTarget {
    if (typeof value !== "object" || value === null) return false;
    const { kind, id } = value as { readonly kind?: unknown; readonly id?: unknown };
    return isKind(kind) && typeof id === "string" && id.length <= MAX_TEXT_LENGTH && ID_FORMS[kind](id);
}

function readNamed(text: string, separator: "/" | ":"): OpenTarget | undefined {
    const at = text.indexOf(separator);
    const target = { kind: text.slice(0, at), id: text.slice(at + 1) };
    return isOpenTarget(target) ? target : undefined;
}

function isKind(value: unknown): value is OpenTargetKind {
    return value === "task" || value === "note" || value === "chat";
}

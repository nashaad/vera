import type { KeyboardEvent } from "react";

import type { ProjectInput, TaskInput } from "../../../../../packages/arc/src/types.ts";

export interface ArcTaskCreateDraft {
    readonly title: string;
    readonly body: string;
    readonly priority: number;
    readonly project: number | null;
}

export interface ArcProjectCreateDraft {
    readonly name: string;
    readonly brief: string;
    readonly targetDate: string;
}

export interface ArcCreateValid<Input> {
    readonly input: Input;
    readonly error: null;
}

export interface ArcCreateInvalid {
    readonly input: null;
    readonly error: string;
}

export type ArcCreatePreparation<Input> = ArcCreateValid<Input> | ArcCreateInvalid;

const ARC_TITLE_LIMIT = 500;
const ARC_BODY_LIMIT_BYTES = 256 * 1024;
const ARC_BRIEF_LIMIT_BYTES = 64 * 1024;

export function validateArcCreateName(value: string, kind: "task" | "project"): string | null {
    const trimmed = value.trim();
    const label = kind === "task" ? "Title" : "Name";
    if (!trimmed) {
        return `${label} is required.`;
    }
    const counted = kind === "task" ? value : trimmed;
    let length = 0;
    for (const _character of counted) {
        length++;
        if (length > ARC_TITLE_LIMIT) {
            return `${label} must be at most ${ARC_TITLE_LIMIT} characters.`;
        }
    }
    return null;
}

export function validateArcCreateText(value: string, kind: "body" | "brief"): string | null {
    const limit = kind === "body" ? ARC_BODY_LIMIT_BYTES : ARC_BRIEF_LIMIT_BYTES;
    if (new TextEncoder().encode(value).length > limit) {
        return `${kind === "body" ? "Body" : "Brief"} exceeds ${limit} UTF-8 bytes.`;
    }
    return null;
}

export function prepareArcTaskCreate(draft: ArcTaskCreateDraft): ArcCreatePreparation<TaskInput> {
    const error = validateArcCreateName(draft.title, "task") ?? validateArcCreateText(draft.body, "body");
    if (error) {
        return { input: null, error };
    }
    return {
        input: {
            title: draft.title,
            body: draft.body,
            priority: draft.priority,
            project: draft.project,
        },
        error: null,
    };
}

export function prepareArcProjectCreate(draft: ArcProjectCreateDraft): ArcCreatePreparation<ProjectInput> {
    const error = validateArcCreateName(draft.name, "project") ?? validateArcCreateText(draft.brief, "brief");
    if (error) {
        return { input: null, error };
    }
    return {
        input: {
            name: draft.name,
            brief: draft.brief,
            targetDate: draft.targetDate || null,
        },
        error: null,
    };
}

export function submitArcCreateOnEnter(
    event: KeyboardEvent<HTMLInputElement>,
    submit: () => void,
): void {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) {
        return;
    }
    event.preventDefault();
    submit();
}

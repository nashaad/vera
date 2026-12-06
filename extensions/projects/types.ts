import type { JsonValue } from "../../src/sdk/json.ts";

export type SessionRole = "coordinator" | "thread";

export interface StoredValue {
    readonly value: JsonValue;
    readonly by: string;
    readonly at: number;
}

export type Values = Readonly<Record<string, StoredValue>>;

export interface ProjectSession {
    readonly id: string;
    readonly role: SessionRole;
    readonly values: Values;
    readonly added_at?: number;
}

export interface ProjectRecord {
    readonly schema_version: 1;
    readonly id: string;
    readonly title: string;
    readonly ask: string;
    readonly created_at: number;
    readonly updated_at: number;
    readonly description_version: number;
    readonly sessions: readonly ProjectSession[];
    readonly values: Values;
}

/** The list row, deliberately without the ask or any values. */
export interface ProjectSummary {
    readonly id: string;
    readonly title: string;
    readonly created_at: number;
    readonly updated_at: number;
    readonly session_count: number;
    readonly coordinator_count: number;
}

export interface ProjectCursor {
    readonly updated_at: number;
    readonly id: string;
}

export interface ProjectDescription {
    readonly text: string;
    readonly version: number;
    readonly updated_at: number;
}

export interface ListProjectsInput {
    readonly query?: string;
    readonly cursor?: ProjectCursor;
    readonly limit?: number;
}

export interface ListProjectsResult {
    readonly projects: readonly ProjectSummary[];
    readonly next_cursor: ProjectCursor | null;
    readonly total: number;
}

export interface SetValueInput {
    readonly value: JsonValue | null;
    readonly by: string;
}

export interface SessionPlan {
    readonly project: {
        readonly id: string;
        readonly title: string;
        readonly role: SessionRole;
        readonly folder: string;
        readonly plan_path: string;
    } | null;
}

export interface ProjectPlan {
    readonly id: string;
    readonly title: string;
    readonly folder: string;
    readonly plan_path: string;
}

export interface ProjectPlanResult {
    readonly project: ProjectPlan | null;
}

import type { Database } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";
import type { ArcStore, TaskStatus, ProjectStatus } from "./types.ts";

export interface Context {
    db: Database;
    account: string;
    place: string;
}

const contexts = new WeakMap<ArcStore, Context>();

export function register(store: ArcStore, context: Context): void {
    contexts.set(store, context);
}

export function contextOf(store: ArcStore): Context {
    const context = contexts.get(store);
    if (!context) throw new ArcStoreError("conflict", "Arc store is closed or invalid");
    return context;
}

export function unregister(store: ArcStore): void {
    contexts.delete(store);
}

export const taskStatuses: readonly TaskStatus[] = ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"];
export const projectStatuses: readonly ProjectStatus[] = ["planned", "in_progress", "completed"];

export function text(value: unknown, name: string, required = false): string {
    if (typeof value !== "string" || (required && value.trim().length === 0)) {
        const guidance = name === "title" ? ". Use a nonblank string of at most 500 characters." : name === "topic" || name === "assignee" ? ". Use a string of at most 200 characters." : "";
        throw new ArcStoreError("invalid_request", `Invalid ${name}${guidance}`);
    }
    return value;
}

export function nullableText(value: unknown, name: string): string | null {
    return value === null ? null : text(value, name);
}

export function timestamp(value: unknown, name: string): string {
    const raw = text(value, name, true);
    const goTime = /^(\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?) ([+-]\d\d)(\d\d)(?: \S+)?(?: m=\S+)?$/.exec(raw);
    const normalized = goTime ? `${goTime[1]!.replace(" ", "T")}${goTime[2]}:${goTime[3]}`
        : /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)
            ? raw.replace(" ", "T") + "Z" : raw;
    const date = new Date(normalized);
    const day = /^\d{4}-\d\d-\d\d/.exec(raw)?.[0];
    const parsedDay = day ? new Date(day) : null;
    if (Number.isNaN(date.getTime()) || (day && (!parsedDay || Number.isNaN(parsedDay.getTime()) || parsedDay.toISOString().slice(0, 10) !== day))) {
        throw new ArcStoreError("invalid_request", `Invalid ${name}: ${raw}`);
    }
    return date.toISOString();
}

export function optionalTimestamp(value: unknown, name: string): string | null {
    return value === null ? null : timestamp(value, name);
}

export function dateOnly(value: unknown, name: string): string | null {
    if (value === null) return null;
    const raw = text(value, name, true);
    if (!/^\d{4}-\d\d-\d\d$/.test(raw) || timestamp(raw, name).slice(0, 10) !== raw) {
        throw new ArcStoreError("invalid_request", `Invalid ${name}: ${raw}`);
    }
    return raw;
}

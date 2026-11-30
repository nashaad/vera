import { ArcStoreError } from "./errors.ts";
import type { Context } from "./internal.ts";

const SHORT_NAME = /^[a-z][a-z0-9]{0,15}$/;

export function validateShortName(name: string, label: string): void {
    if (typeof name !== "string" || !SHORT_NAME.test(name)) throw new ArcStoreError("invalid_request", `Invalid ${label}: ${name}`);
}

export function fullId(context: Context, number: number): string {
    return `${context.account}/${context.place}/${number}`;
}

export function localNumber(context: Context, ref: string): number | null {
    const prefix = `${context.account}/${context.place}/`;
    const shortPrefix = `${context.place}-`;
    const suffix = ref.startsWith(prefix) ? ref.slice(prefix.length)
        : ref.startsWith(shortPrefix) ? ref.slice(shortPrefix.length) : "";
    if (!/^\d+$/.test(suffix)) return null;
    const number = Number(suffix);
    return Number.isSafeInteger(number) ? number : null;
}

export function resolveKey(context: Context, ref: string): number | null {
    if (typeof ref !== "string" || !ref) throw new ArcStoreError("invalid_request", "Invalid task reference");
    const number = localNumber(context, ref);
    const row = number !== null
        ? context.db.query<{ id: number }, [string, number]>("SELECT id FROM tasks WHERE place = ? AND number = ?").get(context.place, number)
        : context.db.query<{ id: number }, [string]>("SELECT task_id AS id FROM aliases WHERE old_id = ?").get(ref);
    return row?.id ?? null;
}

export function requireKey(context: Context, ref: string, label = "Task"): number {
    const key = resolveKey(context, ref);
    if (key === null) throw new ArcStoreError("not_found", `${label} not found: ${ref.slice(0, 80)}. Check the ID or alias, or list tasks and retry.`);
    return key;
}

export function nextNumber(context: Context): number {
    const row = context.db.query<{ value: number }, [string]>(
        "UPDATE counters SET value = value + 1 WHERE place = ? RETURNING value",
    ).get(context.place);
    if (!row || !Number.isSafeInteger(row.value)) throw new ArcStoreError("conflict", "Arc task counter exhausted or missing");
    return row.value;
}

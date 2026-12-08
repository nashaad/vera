import { relativeTime } from "../protocol/sessions.ts";

export function formatWhen(at: number | undefined): string {
    const age = relativeTime(at, Date.now());
    if (age === "") return "";
    return age === "now" ? "just now" : `${age} ago`;
}

export function exactWhen(at: number | undefined): string | undefined {
    return at === undefined ? undefined : new Date(at).toLocaleString();
}
